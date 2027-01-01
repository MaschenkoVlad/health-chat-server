import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { validateEnvironment } from '../src/config/environment';
import {
  ACCESS_TOKENS,
  IDENTITY_STORE,
  type AccessTokensPort,
  type IdentityStore,
} from '../src/modules/auth/application/auth.ports';
import { MODEL_REGISTRY } from '../src/modules/chat/application/ports/model-registry.port';
import {
  CONVERSATIONS,
  type ConversationStore,
  type ConversationSummary,
} from '../src/modules/conversations/application/conversation.port';
import { ConfiguredModelRegistry } from '../src/modules/llm/configured-model-registry';
import { fakeModel } from './fixtures/fake-model';

const origin = 'http://localhost:5173';
const user = { id: randomUUID(), email: 'synthetic@example.test' };
const principal = { userId: user.id, sessionId: randomUUID() };
const chat: ConversationSummary = {
  id: randomUUID(),
  title: 'Synthetic',
  revision: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const invalidRequest = {
  statusCode: 400,
  code: 'INVALID_REQUEST',
  message: 'Invalid request.',
};
const nulTexts = [
  '\u0000',
  '\u0000Synthetic',
  'Syn\u0000thetic',
  'Synthetic\u0000',
];
const validText = 'Уход 🧴\nSynthetic\ttext \\u0000';

function mockPortMethod<T extends (...args: never[]) => unknown>() {
  return jest.fn<ReturnType<T>, Parameters<T>>();
}

/** Real controllers, guards, DTOs and use cases; only persistence and provider ports are fake. */
describe('Account HTTP regressions without PostgreSQL', () => {
  let app: NestExpressApplication<Server>;
  let server: Server;
  let token: string;
  const model = fakeModel('groq');
  const identity = {
    register: mockPortMethod<IdentityStore['register']>(),
    findLogin: mockPortMethod<IdentityStore['findLogin']>(),
    openSession: mockPortMethod<IdentityStore['openSession']>(),
    active: mockPortMethod<IdentityStore['active']>(),
    rotate: mockPortMethod<IdentityStore['rotate']>(),
    logout: mockPortMethod<IdentityStore['logout']>(),
  } satisfies jest.Mocked<IdentityStore>;
  const store = {
    applyOperation: mockPortMethod<ConversationStore['applyOperation']>(),
    create: mockPortMethod<ConversationStore['create']>(),
    list: mockPortMethod<ConversationStore['list']>(),
    load: mockPortMethod<ConversationStore['load']>(),
    rename: mockPortMethod<ConversationStore['rename']>(),
    delete: mockPortMethod<ConversationStore['delete']>(),
    snapshot: mockPortMethod<ConversationStore['snapshot']>(),
    commit: mockPortMethod<ConversationStore['commit']>(),
  } satisfies jest.Mocked<ConversationStore>;

  beforeAll(async () => {
    const config = validateEnvironment({
      ...process.env,
      FRONTEND_ORIGIN: origin,
      AUTH_COOKIE_SECURE: 'false',
    });
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ConfigService)
      .useValue(new ConfigService(config))
      .overrideProvider(IDENTITY_STORE)
      .useValue(identity)
      .overrideProvider(CONVERSATIONS)
      .useValue(store)
      .overrideProvider(MODEL_REGISTRY)
      .useValue(new ConfiguredModelRegistry([model.entry]))
      .compile();
    app = module.createNestApplication<NestExpressApplication<Server>>();
    configureApp(app);
    await app.init();
    server = app.getHttpServer();
    token = app.get<AccessTokensPort>(ACCESS_TOKENS).issue(principal);
  });
  beforeEach(() => {
    for (const mock of [...Object.values(identity), ...Object.values(store)])
      mock.mockReset();
    model.reset();
    identity.active.mockResolvedValue(user);
    identity.register.mockResolvedValue({
      user,
      sessionId: principal.sessionId,
      expiresAt: new Date(Date.now() + 86400_000),
    });
    store.snapshot.mockResolvedValue([]);
    store.commit.mockResolvedValue(undefined);
    store.create.mockImplementation((_principal, title) =>
      Promise.resolve({ ...chat, title }),
    );
    store.rename.mockImplementation((_principal, _id, title) =>
      Promise.resolve({ ...chat, title, revision: 1 }),
    );
  });
  afterEach(() => expect(globalThis.fetch).not.toHaveBeenCalled());
  afterAll(async () => {
    await app?.close();
  });

  function noProviderCalls() {
    expect(model.decide).not.toHaveBeenCalled();
    expect(model.generate).not.toHaveBeenCalled();
    expect(model.stream).not.toHaveBeenCalled();
  }

  describe('8D conversation operations', () => {
    const path = '/api/conversation-operations';
    const operationId = randomUUID();
    const create = { operationId, kind: 'create', title: validText } as const;
    const remove = {
      operationId,
      kind: 'delete',
      conversationId: chat.id,
      expectedRevision: 3,
    } as const;
    const rename = { ...remove, kind: 'rename', title: validText } as const;
    const unauthorized = {
      statusCode: 401,
      code: 'UNAUTHENTICATED',
      message: 'Invalid credentials or session.',
    };
    const submit = () =>
      request(server).post(path).auth(token, { type: 'bearer' });

    afterEach(noProviderCalls);

    it.each([create, rename, remove] as const)(
      'projects a normalized $kind and returns only the receipt',
      async (operation) => {
        const receipt = {
          operationId,
          kind: operation.kind,
          conversationId: chat.id,
          appliedRevision:
            operation.kind === 'delete'
              ? null
              : operation.kind === 'create'
                ? 0
                : 4,
        };
        store.applyOperation.mockResolvedValue(receipt);
        await submit()
          .send({
            ...operation,
            operationId: operationId.toUpperCase(),
            ...('title' in operation
              ? { title: `  ${operation.title}  ` }
              : {}),
            ...('conversationId' in operation
              ? { conversationId: chat.id.toUpperCase() }
              : {}),
          })
          .expect(200, receipt)
          .expect('Cache-Control', 'no-store');
        expect(store.applyOperation).toHaveBeenCalledWith(principal, operation);
      },
    );

    it('requires bearer authentication and a live session even for replays', async () => {
      await request(server)
        .post(path)
        .set('Cookie', 'hb_refresh=synthetic')
        .send(create)
        .expect(401, unauthorized)
        .expect('Cache-Control', 'no-store');
      await request(server)
        .post(path)
        .auth('invalid', { type: 'bearer' })
        .send(create)
        .expect(401, unauthorized);
      identity.active.mockResolvedValue(null);
      await submit().send(create).expect(401, unauthorized);
      expect(store.applyOperation).not.toHaveBeenCalled();
    });

    it('rejects batches, cross-kind fields, prototype keys and non-metadata input before storage', async () => {
      for (const body of [
        [create],
        {},
        { kind: 'create', operationId },
        { ...create, kind: ['create'] },
        { ...create, kind: 'constructor' },
        { ...create, operationId: 'bad' },
        { ...rename, operationId: undefined },
        { ...remove, operationId: null },
        { ...create, kind: 'send' },
        { ...create, expectedRevision: 0 },
        { ...create, conversationId: chat.id },
        { ...rename, conversationId: 'invalid' },
        { ...remove, conversationId: undefined },
        { ...remove, conversationId: [chat.id] },
        { ...rename, title: undefined },
        { ...remove, expectedRevision: undefined },
        { ...remove, title: null },
        { ...create, ['__proto__']: {} },
        { ...rename, constructor: {} },
        { ...remove, prototype: {} },
        { ...rename, toString: 'unexpected' },
        ...[
          'userId',
          'ownerId',
          'accountId',
          'turns',
          'history',
          'message',
          'prompt',
          'modelId',
          'temperature',
          'credentials',
          'accessToken',
          'fingerprint',
        ].map((key) => ({ ...create, [key]: 'synthetic' })),
        ...[null, 1, false, ' ', '😀'.repeat(51), ...nulTexts].flatMap(
          (title) => [
            { ...create, title },
            { ...rename, title },
          ],
        ),
        ...[null, '3', -1, 3.1, 2147483647].flatMap((expectedRevision) => [
          { ...rename, expectedRevision },
          { ...remove, expectedRevision },
        ]),
      ]) {
        await submit().send(body).expect(400, invalidRequest);
      }
      await submit()
        .query({ userId: user.id })
        .send(create)
        .expect(400, invalidRequest);
      await submit().type('form').send(create).expect(400, invalidRequest);
      await submit().type('json').send('{').expect(400, invalidRequest);
      expect(store.applyOperation).not.toHaveBeenCalled();
    });
  });

  it.each(['Bearer', 'bearer', 'BEARER', 'bEaReR'])(
    'accepts %s on identity and conversation routes with a real access token',
    async (scheme) => {
      await request(server)
        .get('/api/auth/me')
        .set('Authorization', `${scheme} ${token}`)
        .expect(200, { user });
      await request(server)
        .post('/api/conversations')
        .set('Authorization', `${scheme} ${token}`)
        .send({})
        .expect(201);
      expect(identity.active).toHaveBeenCalledWith(principal);
      expect(store.create).toHaveBeenCalledWith(principal, 'New conversation');
      noProviderCalls();
    },
  );

  it('still rejects invalid tokens and revoked sessions with lowercase bearer', async () => {
    await request(server)
      .get('/api/auth/me')
      .set('Authorization', 'bearer synthetic-invalid-token')
      .expect(401);
    expect(identity.active).not.toHaveBeenCalled();

    identity.active.mockResolvedValue(null);
    await request(server)
      .get('/api/auth/me')
      .set('Authorization', `bearer ${token}`)
      .expect(401);
    await request(server)
      .post('/api/conversations')
      .set('Authorization', `bearer ${token}`)
      .send({})
      .expect(401);
    expect(identity.active).toHaveBeenCalledWith(principal);
    expect(store.create).not.toHaveBeenCalled();
    noProviderCalls();
  });

  describe.each(['application/json', 'text/event-stream'])('%s', (accept) => {
    function send(message: string) {
      return request(server)
        .post(`/api/conversations/${chat.id}/messages`)
        .auth(token, { type: 'bearer' })
        .set('Accept', accept)
        .send({ message, clientTurnId: randomUUID(), expectedRevision: 0 });
    }

    it.each(nulTexts)(
      'rejects NUL input before provider calls or conversation access (case %#)',
      async (message) => {
        await send(message)
          .expect(400, invalidRequest)
          .expect('Content-Type', /json/);
        noProviderCalls();
        expect(store.snapshot).not.toHaveBeenCalled();
        expect(store.commit).not.toHaveBeenCalled();
      },
    );

    it('rejects a NUL answer before review, persistence or SSE delivery', async () => {
      model.generate.mockResolvedValue({ text: 'Synthetic\u0000answer' });
      model.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield { type: 'delta', text: 'Synthetic' };
        yield { type: 'delta', text: '\u0000' };
        yield { type: 'delta', text: 'answer' };
        yield { type: 'complete' };
      });
      const response = await send('What is moisturizer?')
        .expect(502, {
          statusCode: 502,
          code: 'PROVIDER_INVALID_RESPONSE',
          message: 'The provider returned an invalid or incomplete answer.',
        })
        .expect('Content-Type', /json/);
      expect(model.decide).toHaveBeenCalledTimes(1);
      expect(model.generate).toHaveBeenCalledTimes(
        accept === 'application/json' ? 1 : 0,
      );
      expect(model.stream).toHaveBeenCalledTimes(
        accept === 'text/event-stream' ? 1 : 0,
      );
      expect(store.commit).not.toHaveBeenCalled();
      expect(response.text).not.toContain('Synthetic');
      expect(response.text).not.toContain('event:');
    });

    it('preserves Unicode, whitespace and literal escape text in messages and answers', async () => {
      model.generate.mockResolvedValue({ text: validText });
      model.stream.mockImplementation(async function* () {
        await Promise.resolve();
        yield { type: 'delta', text: validText };
        yield { type: 'complete' };
      });
      await send(validText).expect(200);
      expect(store.commit).toHaveBeenCalledWith(
        principal,
        chat.id,
        expect.objectContaining({ message: validText }),
        { answer: validText, outcome: 'answer' },
        'groq-default',
        expect.any(AbortSignal),
      );
      expect(model.decide).toHaveBeenCalledTimes(2);
    });
  });

  it.each(nulTexts)(
    'rejects NUL titles on create and rename (case %#)',
    async (title) => {
      await request(server)
        .post('/api/conversations')
        .auth(token, { type: 'bearer' })
        .send({ title })
        .expect(400, invalidRequest);
      await request(server)
        .patch(`/api/conversations/${chat.id}`)
        .auth(token, { type: 'bearer' })
        .send({ title, expectedRevision: 0 })
        .expect(400, invalidRequest);
      expect(store.create).not.toHaveBeenCalled();
      expect(store.rename).not.toHaveBeenCalled();
      noProviderCalls();
    },
  );

  it('preserves valid title content after trimming on create and rename', async () => {
    await request(server)
      .post('/api/conversations')
      .auth(token, { type: 'bearer' })
      .send({ title: ` ${validText} ` })
      .expect(201);
    await request(server)
      .patch(`/api/conversations/${chat.id}`)
      .auth(token, { type: 'bearer' })
      .send({ title: ` ${validText} `, expectedRevision: 0 })
      .expect(200);
    expect(store.create).toHaveBeenCalledWith(principal, validText);
    expect(store.rename).toHaveBeenCalledWith(principal, chat.id, validText, 0);
    noProviderCalls();
  });

  it('keeps the refresh cookie after a failed logout and revokes on retry before clearing it', async () => {
    const agent = request.agent(server);
    const post = (path: string) =>
      agent
        .post(`/api/auth/${path}`)
        .set('Origin', origin)
        .set('X-Requested-With', 'HealthBeautyAI');
    await post('register')
      .send({
        email: user.email,
        password: 'Synthetic password with spaces 42',
      })
      .expect(201);
    const digest = identity.register.mock.calls[0][2];
    identity.logout.mockRejectedValueOnce(
      new Error('Synthetic storage failure'),
    );
    identity.logout.mockImplementationOnce(() => {
      identity.active.mockResolvedValue(null);
      return Promise.resolve();
    });

    const failure = await post('logout').send({}).expect(500, {
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: 'An internal error occurred.',
    });
    expect(failure.headers['set-cookie']).toBeUndefined();
    expect(identity.logout).toHaveBeenNthCalledWith(1, digest);
    await request(server)
      .get('/api/auth/me')
      .auth(token, { type: 'bearer' })
      .expect(200);

    const success = await post('logout').send({}).expect(204);
    expect(identity.logout).toHaveBeenNthCalledWith(2, digest);
    expect(success.headers['set-cookie']).toEqual([
      expect.stringContaining(
        'hb_refresh=; Path=/api/auth; Expires=Thu, 01 Jan 1970',
      ),
    ]);
    await request(server)
      .get('/api/auth/me')
      .auth(token, { type: 'bearer' })
      .expect(401);

    await post('logout').send({}).expect(204);
    expect(identity.logout).toHaveBeenCalledTimes(2);
    noProviderCalls();
  });
});
