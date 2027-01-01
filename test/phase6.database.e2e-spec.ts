import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { Response } from 'express';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { validateEnvironment } from '../src/config/environment';
import { DatabaseService } from '../src/infrastructure/database/database.service';
import { MODEL_REGISTRY } from '../src/modules/chat/application/ports/model-registry.port';
import { ConfiguredModelRegistry } from '../src/modules/llm/configured-model-registry';
import { fakeModel } from './fixtures/fake-model';
import {
  CONVERSATIONS,
  type ConversationStore,
  type ConversationSummary,
  type SavedTurn,
} from '../src/modules/conversations/application/conversation.port';
import { SendPrivateMessageUseCase } from '../src/modules/conversations/application/send-private-message.use-case';
import {
  IDENTITY_STORE,
  type IdentityStore,
} from '../src/modules/auth/application/auth.ports';
import { CredentialsAdapter } from '../src/modules/auth/infrastructure/credentials.adapter';
import {
  TurnCancelledError,
  TextGenerationError,
} from '../src/modules/chat/application/ports/text-generation.error';

interface SessionBody {
  user: { id: string; email: string };
  accessToken: string;
  expiresIn: number;
}
interface Page {
  conversation: ConversationSummary;
  turns: SavedTurn[];
  nextBefore: number | null;
}
const origin = 'http://localhost:5173';
const password = 'Synthetic password with spaces 42';
const describeDatabase = process.env.TEST_DATABASE_URL
  ? describe
  : describe.skip;

describeDatabase(
  'Phase 6 isolated PostgreSQL + HTTP (no live providers)',
  () => {
    let app: NestExpressApplication<Server>;
    let db: DatabaseService;
    let store: ConversationStore;
    let identity: IdentityStore;
    let privateResponse: Response | undefined;
    const model = fakeModel('groq');
    const ids: string[] = [];
    const credentials = new CredentialsAdapter();

    beforeEach(async () => {
      model.reset();
      privateResponse = undefined;
      const config = validateEnvironment({
        ...process.env,
        FRONTEND_ORIGIN: origin,
        AUTH_COOKIE_SECURE: 'false',
      });
      const module = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(ConfigService)
        .useValue(new ConfigService(config))
        .overrideProvider(MODEL_REGISTRY)
        .useValue(new ConfiguredModelRegistry([model.entry]))
        .compile();
      app = module.createNestApplication<NestExpressApplication<Server>>();
      app.use((req: { url: string }, res: Response, next: () => void) => {
        if (req.url.includes('/messages')) privateResponse = res;
        next();
      });
      configureApp(app);
      await app.init();
      db = app.get(DatabaseService);
      store = app.get<ConversationStore>(CONVERSATIONS);
      identity = app.get<IdentityStore>(IDENTITY_STORE);
    });
    afterEach(async () => {
      jest.restoreAllMocks();
      if (db)
        await db.user.deleteMany({ where: { id: { in: ids.splice(0) } } });
      if (app) await app.close();
    });

    function post(path: string) {
      return request(app.getHttpServer())
        .post(`/api/auth/${path}`)
        .set('Origin', origin)
        .set('X-Requested-With', 'HealthBeautyAI');
    }
    async function register() {
      const email = `${randomUUID()}@example.test`;
      const response = await post('register')
        .send({ email, password })
        .expect(201);
      const body = response.body as SessionBody;
      ids.push(body.user.id);
      const cookie = String(response.headers['set-cookie'][0]).split(';')[0];
      return { ...body, cookie, email };
    }
    async function conversation(token: string) {
      const response = await request(app.getHttpServer())
        .post('/api/conversations')
        .auth(token, { type: 'bearer' })
        .send({})
        .expect(201);
      return response.body as ConversationSummary;
    }
    function send(
      token: string,
      id: string,
      expectedRevision = 0,
      clientTurnId = randomUUID(),
    ) {
      return request(app.getHttpServer())
        .post(`/api/conversations/${id}/messages`)
        .auth(token, { type: 'bearer' })
        .send({
          message: 'What is a moisturizer?',
          expectedRevision,
          clientTurnId,
        });
    }
    async function principal(userId: string) {
      const session = await db.session.findFirstOrThrow({ where: { userId } });
      return { userId, sessionId: session.id };
    }

    describe('6A constraints, pagination and atomicity', () => {
      it('enforces unique canonical email and nonnegative revisions in PostgreSQL', async () => {
        const user = await register();
        await expect(
          db.user.create({
            data: { email: user.email, passwordHash: 'synthetic' },
          }),
        ).rejects.toMatchObject({ code: 'P2002' });
        await expect(
          db.user.create({
            data: { email: 'UPPER@example.test', passwordHash: 'synthetic' },
          }),
        ).rejects.toThrow();
        await expect(
          db.conversation.create({
            data: { ownerId: user.user.id, title: 'Synthetic', revision: -1 },
          }),
        ).rejects.toThrow();
      });
      it('uses owner-scoped keyset pages with timestamp tie-breakers', async () => {
        const a = await register();
        const b = await register();
        const when = new Date('2026-01-01T00:00:00.000Z');
        await db.conversation.createMany({
          data: Array.from({ length: 23 }, () => ({
            id: randomUUID(),
            ownerId: a.user.id,
            title: 'Synthetic',
            updatedAt: when,
          })),
        });
        const page = await store.list(a.user.id);
        expect(page.items).toHaveLength(20);
        const older = await store.list(a.user.id, page.nextCursor ?? undefined);
        expect(older.items).toHaveLength(3);
        expect(
          new Set([...page.items, ...older.items].map((item) => item.id)).size,
        ).toBe(23);
        expect(
          await store.list(b.user.id, page.nextCursor ?? undefined),
        ).toEqual({ items: [], nextCursor: null });
      });
      it('enforces duplicate turn/sequence constraints, rolls back revision and cascades deletion', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        const who = await principal(user.user.id);
        const clientTurnId = randomUUID();
        const input = {
          message: 'Synthetic question',
          clientTurnId,
          expectedRevision: 0,
        };
        await store.commit(
          who,
          chat.id,
          input,
          { answer: 'Synthetic answer', outcome: 'answer' },
          'groq-default',
        );
        await expect(
          store.commit(
            who,
            chat.id,
            { ...input, expectedRevision: 1 },
            { answer: 'Another answer', outcome: 'answer' },
            'groq-default',
          ),
        ).rejects.toMatchObject({ code: 'CONFLICT' });
        expect(
          (await store.load(user.user.id, chat.id)).conversation.revision,
        ).toBe(1);
        await expect(
          db.turn.create({
            data: {
              conversationId: chat.id,
              clientTurnId: randomUUID(),
              sequence: 1,
              message: 'Synthetic',
              answer: 'Synthetic',
              outcome: 'answer',
              modelId: 'groq-default',
            },
          }),
        ).rejects.toMatchObject({ code: 'P2002' });
        await store.delete(who, chat.id);
        expect(
          await db.turn.count({ where: { conversationId: chat.id } }),
        ).toBe(0);
      });
      it('paginates turns by exclusive sequence and selects only newest eligible pairs', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        await db.turn.createMany({
          data: Array.from({ length: 25 }, (_, i) => ({
            conversationId: chat.id,
            clientTurnId: randomUUID(),
            sequence: i + 1,
            message: `Question ${i + 1}`,
            answer: `Answer ${i + 1}`,
            outcome: i === 24 ? 'safety' : 'answer',
            modelId: 'groq-default',
          })),
        });
        const page = await store.load(user.user.id, chat.id);
        expect(page.turns.map((turn) => turn.sequence)).toEqual(
          Array.from({ length: 20 }, (_, i) => i + 6),
        );
        expect(
          (
            await store.load(
              user.user.id,
              chat.id,
              page.nextBefore ?? undefined,
            )
          ).turns,
        ).toHaveLength(5);
        expect(
          (
            await store.snapshot(user.user.id, chat.id, {
              message: 'Follow-up',
              clientTurnId: randomUUID(),
              expectedRevision: 0,
            })
          ).map((turn) => turn.content),
        ).toEqual(
          [21, 22, 23, 24].flatMap((i) => [`Question ${i}`, `Answer ${i}`]),
        );
      });
      it('bounds UTF-16 history and retains complete recent pairs', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        await db.turn.createMany({
          data: Array.from({ length: 4 }, (_, i) => ({
            conversationId: chat.id,
            clientTurnId: randomUUID(),
            sequence: i + 1,
            message: 'q'.repeat(2000),
            answer: 'a'.repeat(8000),
            outcome: 'answer',
            modelId: 'groq-default',
          })),
        });
        const history = await store.snapshot(user.user.id, chat.id, {
          message: 'Follow-up',
          clientTurnId: randomUUID(),
          expectedRevision: 0,
        });
        expect(history).toHaveLength(4);
        expect(
          history.reduce((sum, item) => sum + item.content.length, 0),
        ).toBe(20000);
      });
    });

    describe('6B identity lifecycle and browser boundary', () => {
      it('register → me → refresh → logout invalidates old and new bearer tokens', async () => {
        const agent = request.agent(app.getHttpServer());
        const email = `${randomUUID()}@example.test`;
        const registered = await agent
          .post('/api/auth/register')
          .set('Origin', origin)
          .set('X-Requested-With', 'HealthBeautyAI')
          .send({ email: ` ${email.toUpperCase()} `, password })
          .expect(201);
        const session = registered.body as SessionBody;
        ids.push(session.user.id);
        expect(session.user.email).toBe(email);
        expect(session.expiresIn).toBe(900);
        expect(Object.keys(session).sort()).toEqual([
          'accessToken',
          'expiresIn',
          'user',
        ]);
        expect(registered.headers['cache-control']).toBe('no-store');
        const cookie = String(registered.headers['set-cookie'][0]);
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Lax');
        expect(cookie).toContain('Path=/api/auth');
        expect(cookie).not.toContain('Domain=');
        await agent
          .get('/api/auth/me')
          .auth(session.accessToken, { type: 'bearer' })
          .expect(200, { user: session.user });
        const refreshed = await agent
          .post('/api/auth/refresh')
          .set('Origin', origin)
          .set('X-Requested-With', 'HealthBeautyAI')
          .send({})
          .expect(200);
        expect(refreshed.headers['set-cookie'][0]).not.toBe(cookie);
        const rows = await db.refreshCredential.findMany({
          where: { session: { userId: session.user.id } },
        });
        expect(rows).toHaveLength(2);
        expect(rows.filter((row) => row.consumedAt)).toHaveLength(1);
        await agent
          .post('/api/auth/logout')
          .set('Origin', origin)
          .set('X-Requested-With', 'HealthBeautyAI')
          .send({})
          .expect(204);
        for (const token of [
          session.accessToken,
          (refreshed.body as SessionBody).accessToken,
        ])
          await agent
            .get('/api/auth/me')
            .auth(token, { type: 'bearer' })
            .expect(401);
        await agent
          .post('/api/auth/logout')
          .set('Origin', origin)
          .set('X-Requested-With', 'HealthBeautyAI')
          .send({})
          .expect(204);
      });
      it('sets Secure for HTTPS/default cookie configuration', async () => {
        app.get(ConfigService).set('AUTH_COOKIE_SECURE', true);
        const email = `${randomUUID()}@example.test`;
        const response = await post('register')
          .send({ email, password })
          .expect(201);
        ids.push((response.body as SessionBody).user.id);
        expect(String(response.headers['set-cookie'][0])).toContain('; Secure');
      });
      it('generic login failure, exact password preservation, conflict and successful login', async () => {
        const user = await register();
        const wrong = await post('login')
          .send({ email: user.email, password: 'Wrong synthetic password' })
          .expect(401);
        const unknown = await post('login')
          .send({ email: 'absent@example.test', password })
          .expect(401);
        expect(wrong.body).toEqual(unknown.body);
        await post('register')
          .send({ email: user.email, password })
          .expect(409);
        await post('login')
          .send({ email: user.email, password: ` ${password}` })
          .expect(401);
        await post('login').send({ email: user.email, password }).expect(200);
      });
      it('commits replay revocation before 401 and clears the invalid cookie', async () => {
        const user = await register();
        const next = await post('refresh')
          .set('Cookie', user.cookie)
          .send({})
          .expect(200);
        const rejected = await post('refresh')
          .set('Cookie', user.cookie)
          .send({})
          .expect(401);
        expect(String(rejected.headers['set-cookie'][0])).toContain(
          'Expires=Thu, 01 Jan 1970',
        );
        expect(
          (
            await db.session.findFirstOrThrow({
              where: { userId: user.user.id },
            })
          ).revokedAt,
        ).not.toBeNull();
        await request(app.getHttpServer())
          .get('/api/auth/me')
          .auth((next.body as SessionBody).accessToken, { type: 'bearer' })
          .expect(401);
      });
      it('serializes simultaneous refreshes; second use revokes the family', async () => {
        const user = await register();
        const results = await Promise.all([
          post('refresh').set('Cookie', user.cookie).send({}),
          post('refresh').set('Cookie', user.cookie).send({}),
        ]);
        expect(results.map((result) => result.status).sort()).toEqual([
          200, 401,
        ]);
        expect(
          (
            await db.session.findFirstOrThrow({
              where: { userId: user.user.id },
            })
          ).revokedAt,
        ).not.toBeNull();
      });
      it('serializes refresh against logout without resurrecting a session', async () => {
        const user = await register();
        const results = await Promise.all([
          post('refresh').set('Cookie', user.cookie).send({}),
          post('logout').set('Cookie', user.cookie).send({}),
        ]);
        expect([200, 401]).toContain(results[0].status);
        expect(results[1].status).toBe(204);
        expect(
          (
            await db.session.findFirstOrThrow({
              where: { userId: user.user.id },
            })
          ).revokedAt,
        ).not.toBeNull();
      });
      it('does not revoke a family for an unrecognized secret', async () => {
        const user = await register();
        await post('refresh')
          .set('Cookie', `hb_refresh=${'x'.repeat(43)}`)
          .send({})
          .expect(401);
        expect(
          (
            await db.session.findFirstOrThrow({
              where: { userId: user.user.id },
            })
          ).revokedAt,
        ).toBeNull();
      });
      it('rejects expired/invalid JWT, wrong purpose and expired family', async () => {
        const user = await register();
        const who = await principal(user.user.id);
        for (const token of [
          'invalid',
          jwt.sign(
            { sub: who.userId, sid: who.sessionId, purpose: 'access', exp: 1 },
            Buffer.from('ab'.repeat(32), 'hex'),
            { issuer: 'health-beauty-api', audience: 'health-beauty-browser' },
          ),
          jwt.sign(
            { sub: who.userId, sid: who.sessionId, purpose: 'refresh' },
            Buffer.from('ab'.repeat(32), 'hex'),
            {
              issuer: 'health-beauty-api',
              audience: 'health-beauty-browser',
              expiresIn: 900,
            },
          ),
        ]) {
          await request(app.getHttpServer())
            .get('/api/auth/me')
            .auth(token, { type: 'bearer' })
            .expect(401);
        }
        await db.session.update({
          where: { id: who.sessionId },
          data: {
            createdAt: new Date(Date.now() - 20000),
            expiresAt: new Date(Date.now() - 10000),
          },
        });
        await request(app.getHttpServer())
          .get('/api/auth/me')
          .auth(user.accessToken, { type: 'bearer' })
          .expect(401);
        await post('refresh').set('Cookie', user.cookie).send({}).expect(401);
      });
      it.each(['register', 'login', 'refresh', 'logout'])(
        'checks Origin, custom header and JSON on %s',
        async (path) => {
          await request(app.getHttpServer())
            .post(`/api/auth/${path}`)
            .send({})
            .expect(403);
          await request(app.getHttpServer())
            .post(`/api/auth/${path}`)
            .set('Origin', 'https://untrusted.example')
            .set('X-Requested-With', 'HealthBeautyAI')
            .send({})
            .expect(403);
          await request(app.getHttpServer())
            .post(`/api/auth/${path}`)
            .set('Origin', origin)
            .send({})
            .expect(403);
          await post(path).type('form').send('x=y').expect(415);
        },
      );
      it('permits explicit credentialed preflight, omits access for foreign origins', async () => {
        const allowed = await request(app.getHttpServer())
          .options('/api/auth/refresh')
          .set('Origin', origin)
          .set('Access-Control-Request-Method', 'POST')
          .set(
            'Access-Control-Request-Headers',
            'content-type,x-requested-with',
          )
          .expect(204);
        expect(allowed.headers['access-control-allow-origin']).toBe(origin);
        expect(allowed.headers['access-control-allow-credentials']).toBe(
          'true',
        );
        const denied = await request(app.getHttpServer())
          .options('/api/auth/refresh')
          .set('Origin', 'https://untrusted.example')
          .set('Access-Control-Request-Method', 'POST');
        expect(denied.headers['access-control-allow-origin']).toBeUndefined();
      });
      it('bounds auth requests per process/IP', async () => {
        for (let i = 0; i < 20; i++) await post('login').send({}).expect(400);
        await post('login').send({}).expect(429);
      });
      it.each(['short', '😀'.repeat(14), '😀'.repeat(129)])(
        'validates password code points',
        async (bad) => {
          await post('register')
            .send({ email: 'synthetic@example.test', password: bad })
            .expect(400);
        },
      );
    });

    describe('6C ownership, reviewed persistence and delivery races', () => {
      it('denies foreign and missing resources equally with zero model calls', async () => {
        const a = await register();
        const b = await register();
        const chat = await conversation(a.accessToken);
        for (const id of [chat.id, randomUUID()]) {
          await request(app.getHttpServer())
            .get(`/api/conversations/${id}`)
            .auth(b.accessToken, { type: 'bearer' })
            .expect(404);
          await request(app.getHttpServer())
            .patch(`/api/conversations/${id}`)
            .auth(b.accessToken, { type: 'bearer' })
            .send({ title: 'Other', expectedRevision: 0 })
            .expect(404);
          await request(app.getHttpServer())
            .delete(`/api/conversations/${id}`)
            .auth(b.accessToken, { type: 'bearer' })
            .expect(404);
          await send(b.accessToken, id).expect(404);
          await expect(
            store.snapshot(b.user.id, id, {
              message: 'Synthetic',
              clientTurnId: randomUUID(),
              expectedRevision: 0,
            }),
          ).rejects.toMatchObject({ code: 'NOT_FOUND' });
        }
        await request(app.getHttpServer())
          .get('/api/conversations')
          .auth(b.accessToken, { type: 'bearer' })
          .expect(200, { items: [], nextCursor: null });
        expect(model.decide).not.toHaveBeenCalled();
        expect(model.generate).not.toHaveBeenCalled();
      });
      it('rejects strict private DTO extras, malformed IDs/cursors, stale revisions and duplicate IDs before generation', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        await request(app.getHttpServer())
          .post(`/api/conversations/${chat.id}/messages`)
          .auth(user.accessToken, { type: 'bearer' })
          .send({
            message: 'Synthetic',
            clientTurnId: randomUUID(),
            expectedRevision: 0,
            history: [],
          })
          .expect(400);
        await send(user.accessToken, 'malformed').expect(400);
        await request(app.getHttpServer())
          .get('/api/conversations?cursor=invalid')
          .auth(user.accessToken, { type: 'bearer' })
          .expect(400);
        await send(user.accessToken, chat.id, 1).expect(409);
        expect(model.decide).not.toHaveBeenCalled();
        const turn = randomUUID();
        await send(user.accessToken, chat.id, 0, turn).expect(200);
        model.reset();
        await send(user.accessToken, chat.id, 1, turn).expect(409);
        expect(model.decide).not.toHaveBeenCalled();
      });
      it('commits JSON and SSE identically before start/headers and keeps guest persistence empty', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        const original = store.commit.bind(store);
        jest.spyOn(store, 'commit').mockImplementation(async (...args) => {
          expect(privateResponse?.headersSent).toBe(false);
          await original(...args);
          expect(privateResponse?.headersSent).toBe(false);
        });
        const json = await send(user.accessToken, chat.id).expect(200);
        const stream = await send(user.accessToken, chat.id, 1)
          .set('Accept', 'text/event-stream')
          .expect(200);
        expect(stream.headers['cache-control']).toBe('no-store, no-transform');
        expect(stream.text).toContain('event: start');
        expect(stream.text).toContain('event: complete');
        expect(stream.text).not.toContain(user.accessToken);
        const page = await store.load(user.user.id, chat.id);
        expect(page.conversation.revision).toBe(2);
        expect(
          page.turns.map((turn) => ({
            answer: turn.answer,
            outcome: turn.outcome,
          })),
        ).toEqual([json.body, json.body]);
        const count = await db.turn.count();
        await request(app.getHttpServer())
          .post('/api/chat/message')
          .send({ message: 'Synthetic guest question' })
          .expect(200);
        expect(await db.turn.count()).toBe(count);
      });
      it('write failure returns safe JSON before any SSE event', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        jest
          .spyOn(store, 'commit')
          .mockRejectedValue(new Error('Synthetic private SQL details'));
        const response = await send(user.accessToken, chat.id)
          .set('Accept', 'text/event-stream')
          .expect(500);
        expect(response.headers['content-type']).toContain('application/json');
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.text).not.toContain('event:');
        expect(response.text).not.toContain('SQL');
        expect((await store.load(user.user.id, chat.id)).turns).toHaveLength(0);
      });
      it.each(['refusal', 'clarification', 'safety'] as const)(
        'saves only public %s templates on rejected review',
        async (outcome) => {
          const user = await register();
          const chat = await conversation(user.accessToken);
          model.generate.mockResolvedValue({
            text: 'Synthetic rejected candidate',
          });
          model.decide.mockImplementation((input) =>
            Promise.resolve({
              text: JSON.stringify(
                input.kind === 'classification'
                  ? {
                      topic:
                        outcome === 'clarification' ? 'unclear' : 'in_scope',
                      risk: 'routine',
                      language: 'en',
                    }
                  : { decision: outcome },
              ),
            }),
          );
          const response = await send(user.accessToken, chat.id).expect(200);
          const page = await store.load(user.user.id, chat.id);
          expect(page.turns[0].outcome).toBe(outcome);
          expect(response.text).not.toContain('rejected candidate');
          expect(page.turns[0].answer).not.toContain('rejected candidate');
          expect(
            await store.snapshot(user.user.id, chat.id, {
              message: 'Follow-up',
              clientTurnId: randomUUID(),
              expectedRevision: 1,
            }),
          ).toEqual([]);
        },
      );
      it('interrupted provider persists nothing', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        model.stream.mockImplementation(async function* () {
          await Promise.resolve();
          yield { type: 'delta', text: 'Synthetic candidate' };
          throw new TextGenerationError('unavailable');
        });
        const response = await send(user.accessToken, chat.id)
          .set('Accept', 'text/event-stream')
          .expect(503);
        expect(response.text).not.toContain('candidate');
        expect((await store.load(user.user.id, chat.id)).turns).toHaveLength(0);
      });
      it('deleted chat or concurrent revision rejects commit without revival or regeneration', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        const who = await principal(user.user.id);
        model.generate.mockImplementation(async () => {
          await store.delete(who, chat.id);
          return { text: 'Synthetic answer' };
        });
        await send(user.accessToken, chat.id).expect(404);
        expect(await db.conversation.count({ where: { id: chat.id } })).toBe(0);
        expect(model.generate).toHaveBeenCalledTimes(1);
      });
      it('concurrent commits advance once and never duplicate a client ID', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        const who = await principal(user.user.id);
        const input = {
          message: 'Synthetic',
          clientTurnId: randomUUID(),
          expectedRevision: 0,
        };
        const results = await Promise.allSettled([
          store.commit(
            who,
            chat.id,
            input,
            { answer: 'Synthetic', outcome: 'answer' },
            'groq-default',
          ),
          store.commit(
            who,
            chat.id,
            input,
            { answer: 'Synthetic', outcome: 'answer' },
            'groq-default',
          ),
        ]);
        expect(
          results.filter((item) => item.status === 'fulfilled'),
        ).toHaveLength(1);
        expect((await store.load(user.user.id, chat.id)).turns).toHaveLength(1);
      });
      it('cancellation before commit skips storage, cancellation after commit retains reconciliation result', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        const who = await principal(user.user.id);
        const useCase = app.get(SendPrivateMessageUseCase);
        const controller = new AbortController();
        controller.abort();
        await expect(
          useCase.execute(
            who,
            chat.id,
            {
              message: 'Synthetic',
              clientTurnId: randomUUID(),
              expectedRevision: 0,
            },
            false,
            controller.signal,
          ),
        ).rejects.toBeInstanceOf(TurnCancelledError);
        expect(model.decide).not.toHaveBeenCalled();
        const before = new AbortController();
        model.generate.mockImplementation(async () => {
          await Promise.resolve();
          before.abort();
          return { text: 'Synthetic' };
        });
        await expect(
          useCase.execute(
            who,
            chat.id,
            {
              message: 'Synthetic',
              clientTurnId: randomUUID(),
              expectedRevision: 0,
            },
            false,
            before.signal,
          ),
        ).rejects.toBeInstanceOf(TurnCancelledError);
        expect((await store.load(user.user.id, chat.id)).turns).toHaveLength(0);
        model.reset();
        const after = new AbortController();
        const original = store.commit.bind(store);
        jest.spyOn(store, 'commit').mockImplementation(async (...args) => {
          await original(...args);
          after.abort();
        });
        const clientTurnId = randomUUID();
        await useCase.execute(
          who,
          chat.id,
          { message: 'Synthetic', clientTurnId, expectedRevision: 0 },
          false,
          after.signal,
        );
        expect(
          (await store.load(user.user.id, chat.id)).turns[0].clientTurnId,
        ).toBe(clientTurnId);
      });
      it('retains a committed pair after the actual HTTP socket disconnects', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        const original = store.commit.bind(store);
        jest.spyOn(store, 'commit').mockImplementation(async (...args) => {
          await original(...args);
          privateResponse?.destroy();
          await new Promise<void>((resolve) => setImmediate(resolve));
        });
        const clientTurnId = randomUUID();
        await expect(
          send(user.accessToken, chat.id, 0, clientTurnId).set(
            'Accept',
            'text/event-stream',
          ),
        ).rejects.toThrow();
        expect(
          (await store.load(user.user.id, chat.id)).turns[0].clientTurnId,
        ).toBe(clientTurnId);
      });
      it('actual disconnect during generation cancels work and saves no candidate', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        let finish!: () => void;
        const ended = new Promise<void>((resolve) => {
          finish = resolve;
        });
        model.generate.mockImplementation(async () => {
          privateResponse?.destroy();
          await new Promise<void>((resolve) => setImmediate(resolve));
          finish();
          return { text: 'Synthetic candidate' };
        });
        await expect(send(user.accessToken, chat.id)).rejects.toThrow();
        await ended;
        expect((await store.load(user.user.id, chat.id)).turns).toHaveLength(0);
      });
      it('observed cancellation inside the commit rolls back its revision and pair', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        const who = await principal(user.user.id);
        const cancel = new AbortController();
        cancel.abort();
        await expect(
          store.commit(
            who,
            chat.id,
            {
              message: 'Synthetic',
              clientTurnId: randomUUID(),
              expectedRevision: 0,
            },
            { answer: 'Synthetic', outcome: 'answer' },
            'groq-default',
            cancel.signal,
          ),
        ).rejects.toBeInstanceOf(TurnCancelledError);
        const page = await store.load(user.user.id, chat.id);
        expect(page.conversation.revision).toBe(0);
        expect(page.turns).toHaveLength(0);
      });
      it('accepts 15 Unicode password code points and preserves boundary spaces', async () => {
        const email = `${randomUUID()}@example.test`;
        const unicodePassword = ` ${'😀'.repeat(13)} `;
        const response = await post('register')
          .send({ email, password: unicodePassword })
          .expect(201);
        ids.push((response.body as SessionBody).user.id);
        await post('login')
          .send({ email, password: unicodePassword })
          .expect(200);
        await post('login')
          .send({ email, password: unicodePassword.trim() })
          .expect(400);
      });
      it('serializes commit and logout on the same session row', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        const who = await principal(user.user.id);
        const results = await Promise.allSettled([
          store.commit(
            who,
            chat.id,
            {
              message: 'Synthetic',
              clientTurnId: randomUUID(),
              expectedRevision: 0,
            },
            { answer: 'Synthetic', outcome: 'answer' },
            'groq-default',
          ),
          identity.logout(credentials.digest(user.cookie.slice(11))),
        ]);
        expect(results[1].status).toBe('fulfilled');
        expect(await identity.active(who)).toBeNull();
        const page = await store.load(user.user.id, chat.id);
        expect(page.turns).toHaveLength(
          results[0].status === 'fulfilled' ? 1 : 0,
        );
      });
      it('rechecks revocation immediately before commit', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        model.generate.mockImplementation(async () => {
          await identity.logout(credentials.digest(user.cookie.slice(11)));
          return { text: 'Synthetic answer' };
        });
        await send(user.accessToken, chat.id).expect(401);
        expect((await store.load(user.user.id, chat.id)).turns).toHaveLength(0);
      });
      it('rename advances exactly once and deletion removes saved pairs', async () => {
        const user = await register();
        const chat = await conversation(user.accessToken);
        const renamed = await request(app.getHttpServer())
          .patch(`/api/conversations/${chat.id}`)
          .auth(user.accessToken, { type: 'bearer' })
          .send({ title: '  Synthetic title  ', expectedRevision: 0 })
          .expect(200);
        expect((renamed.body as ConversationSummary).revision).toBe(1);
        expect((renamed.body as ConversationSummary).title).toBe(
          'Synthetic title',
        );
        await send(user.accessToken, chat.id, 1).expect(200);
        const loaded = await request(app.getHttpServer())
          .get(`/api/conversations/${chat.id}`)
          .auth(user.accessToken, { type: 'bearer' })
          .expect(200);
        expect((loaded.body as Page).turns[0].sequence).toBe(2);
        await request(app.getHttpServer())
          .delete(`/api/conversations/${chat.id}`)
          .auth(user.accessToken, { type: 'bearer' })
          .expect(204);
        expect(
          await db.turn.count({ where: { conversationId: chat.id } }),
        ).toBe(0);
      });
    });
  },
);
