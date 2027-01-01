import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { Response } from 'express';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { DatabaseService } from '../src/infrastructure/database/database.service';
import { AccountError } from '../src/modules/auth/application/account.error';
import {
  ACCESS_TOKENS,
  type AccessTokensPort,
} from '../src/modules/auth/application/auth.ports';
import { MODEL_REGISTRY } from '../src/modules/chat/application/ports/model-registry.port';
import {
  CONVERSATIONS,
  type ConversationOperation,
  type ConversationReceipt,
  type ConversationStore,
} from '../src/modules/conversations/application/conversation.port';
import { ConfiguredModelRegistry } from '../src/modules/llm/configured-model-registry';
import { fakeModel } from './fixtures/fake-model';

const describeDatabase = process.env.TEST_DATABASE_URL
  ? describe
  : describe.skip;
const path = '/api/conversation-operations';
const reused = {
  statusCode: 409,
  code: 'OPERATION_ID_REUSED',
  message: 'Operation ID already used for another request.',
};
const stale = {
  statusCode: 409,
  code: 'REVISION_CONFLICT',
  message: 'The conversation revision has changed.',
};
const missing = {
  statusCode: 404,
  code: 'NOT_FOUND',
  message: 'Conversation not found.',
};
const unauthorized = {
  statusCode: 401,
  code: 'UNAUTHENTICATED',
  message: 'Invalid credentials or session.',
};

describeDatabase('8D conversation operations on PostgreSQL', () => {
  let app: NestExpressApplication<Server>;
  let db: DatabaseService;
  let store: ConversationStore;
  let tokens: AccessTokensPort;
  let a: Awaited<ReturnType<typeof session>>;
  let create: Extract<ConversationOperation, { kind: 'create' }>;
  const model = fakeModel('groq');
  const users: string[] = [];
  let socketResponse: Response | undefined;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MODEL_REGISTRY)
      .useValue(new ConfiguredModelRegistry([model.entry]))
      .compile();
    app = module.createNestApplication<NestExpressApplication<Server>>();
    app.use((req: { url: string }, res: Response, next: () => void) => {
      if (req.url === path) socketResponse = res;
      next();
    });
    configureApp(app);
    await app.init();
    db = app.get(DatabaseService);
    tokens = app.get<AccessTokensPort>(ACCESS_TOKENS);
    store = app.get<ConversationStore>(CONVERSATIONS);
  });
  beforeEach(async () => {
    model.reset();
    a = await account();
    create = {
      operationId: randomUUID(),
      kind: 'create',
      title: 'Morning routine',
    };
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    socketResponse = undefined;
    await db.user.deleteMany({ where: { id: { in: users.splice(0) } } });
    expect(model.decide).not.toHaveBeenCalled();
    expect(model.generate).not.toHaveBeenCalled();
    expect(model.stream).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  afterAll(async () => {
    await app?.close();
  });

  async function account() {
    const { id } = await db.user.create({
      data: {
        email: `${randomUUID()}@example.test`,
        passwordHash: 'synthetic',
      },
    });
    users.push(id);
    return session(id);
  }
  async function session(userId: string) {
    const { id } = await db.session.create({
      data: { userId, expiresAt: new Date(Date.now() + 3600_000) },
    });
    const principal = { userId, sessionId: id };
    return { principal, token: tokens.issue(principal) };
  }
  function submit(operation: ConversationOperation, token = a.token) {
    return request(app.getHttpServer())
      .post(path)
      .auth(token, { type: 'bearer' })
      .send(operation);
  }
  function chats() {
    return db.conversation.findMany({
      where: { ownerId: a.principal.userId },
      select: { id: true, revision: true, title: true },
    });
  }
  function receiptCount() {
    return db.conversationOperationReceipt.count({
      where: { userId: a.principal.userId },
    });
  }

  it('recovers the server UUID after a lost acknowledgement, even after Phase 6 deletion', async () => {
    const apply = store.applyOperation.bind(store);
    jest
      .spyOn(store, 'applyOperation')
      .mockImplementationOnce(async (...args) => {
        const result = await apply(...args);
        socketResponse?.destroy();
        await new Promise<void>((resolve) => setImmediate(resolve));
        return result;
      });
    await expect(submit(create)).rejects.toThrow();
    const rows = await chats();
    expect(rows).toHaveLength(1);
    const [{ id }] = rows;
    expect(id).not.toBe(create.operationId);
    expect(rows[0]).toEqual({ id, revision: 0, title: create.title });
    const receipt = {
      operationId: create.operationId,
      kind: 'create',
      conversationId: id,
      appliedRevision: 0,
    };
    await submit({
      title: '  Morning routine  ',
      kind: 'create',
      operationId: create.operationId.toUpperCase(),
    }).expect(200, receipt);
    expect(await chats()).toEqual(rows);
    await request(app.getHttpServer())
      .delete(`/api/conversations/${id}`)
      .auth(a.token, { type: 'bearer' })
      .expect(204);
    await submit(create).expect(200, receipt);
    await request(app.getHttpServer())
      .get(`/api/conversations/${id}`)
      .auth(a.token, { type: 'bearer' })
      .expect(404, missing);
    expect(await chats()).toEqual([]);
    const saved = await db.conversationOperationReceipt.findMany({
      where: { userId: a.principal.userId },
    });
    expect(saved).toHaveLength(1);
    const { fingerprint, ...persisted } = saved[0];
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(persisted).toEqual({ ...receipt, userId: a.principal.userId });
    await db.user.delete({ where: { id: a.principal.userId } });
    expect(await receiptCount()).toBe(0);
  });

  it('applies parallel duplicates once across separate sessions, including rename and delete', async () => {
    const other = await session(a.principal.userId);
    async function twice(operation: ConversationOperation) {
      const [first, second] = await Promise.all([
        submit(operation).expect(200),
        submit(operation, other.token).expect(200),
      ]);
      expect(second.body).toEqual(first.body);
      return first.body as ConversationReceipt;
    }
    const first = await twice(create);
    const { conversationId } = first;
    expect(first).toEqual({
      operationId: create.operationId,
      kind: 'create',
      conversationId,
      appliedRevision: 0,
    });
    expect(await chats()).toEqual([
      { id: conversationId, revision: 0, title: create.title },
    ]);
    const rename = {
      operationId: randomUUID(),
      kind: 'rename',
      conversationId,
      expectedRevision: 0,
      title: 'Evening',
    } as const;
    const second = await twice(rename);
    expect(second).toEqual({
      operationId: rename.operationId,
      kind: 'rename',
      conversationId,
      appliedRevision: 1,
    });
    expect(await chats()).toEqual([
      { id: conversationId, title: rename.title, revision: 1 },
    ]);
    const remove = {
      operationId: randomUUID(),
      kind: 'delete',
      conversationId,
      expectedRevision: 1,
    } as const;
    const last = await twice(remove);
    expect(last).toEqual({
      operationId: remove.operationId,
      kind: 'delete',
      conversationId,
      appliedRevision: null,
    });
    await submit(create).expect(200, first);
    await submit({
      ...rename,
      conversationId: conversationId.toUpperCase(),
      title: ' Evening ',
    }).expect(200, second);
    await submit(remove).expect(200, last);
    await submit({ ...rename, expectedRevision: 1 }).expect(409, reused);
    await submit({ ...rename, conversationId: randomUUID() }).expect(
      409,
      reused,
    );
    await submit({ ...remove, operationId: rename.operationId }).expect(
      409,
      reused,
    );
    expect(await receiptCount()).toBe(3);
    expect(await chats()).toEqual([]);
  });

  it('resolves conflicting claims to one winner and scopes the same UUID independently for B', async () => {
    const other = await session(a.principal.userId);
    const b = await account();
    const changed = { ...create, title: 'Evening' };
    const results = await Promise.all([
      submit(create),
      submit(changed, other.token),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const [winner, loser] =
      results[0].status === 200 ? [create, changed] : [changed, create];
    expect(results.find((r) => r.status === 409)?.body).toEqual(reused);
    const response = await submit(winner).expect(200);
    const { conversationId } = response.body as ConversationReceipt;
    await submit(loser).expect(409, reused);
    expect(await chats()).toEqual([
      { id: conversationId, revision: 0, title: winner.title },
    ]);
    expect(await receiptCount()).toBe(1);
    const independent = await submit(loser, b.token).expect(200);
    expect((independent.body as ConversationReceipt).conversationId).not.toBe(
      conversationId,
    );
    expect(
      await db.conversation.count({ where: { ownerId: b.principal.userId } }),
    ).toBe(1);
  });

  it('returns identical 404s for missing and foreign targets and leaves no claims', async () => {
    const b = await account();
    const chat = await store.create(b.principal, 'Private');
    for (const conversationId of [chat.id, randomUUID()]) {
      const target = { conversationId, expectedRevision: 0 };
      await submit({
        ...target,
        operationId: randomUUID(),
        kind: 'rename',
        title: 'Changed',
      }).expect(404, missing);
      await submit({
        ...target,
        operationId: randomUUID(),
        kind: 'delete',
      }).expect(404, missing);
    }
    expect(
      (await store.load(b.principal.userId, chat.id)).conversation,
    ).toEqual(chat);
    expect(await receiptCount()).toBe(0);
  });

  it('rejects stale rename and delete after a private commit, then cascades turns on a matched delete', async () => {
    const { id } = await store.create(a.principal, 'Private');
    await store.commit(
      a.principal,
      id,
      { message: 'Synthetic', expectedRevision: 0, clientTurnId: randomUUID() },
      { answer: 'Synthetic', outcome: 'answer' },
      'groq-default',
    );
    const target = { conversationId: id, expectedRevision: 0 };
    await submit({
      ...target,
      operationId: randomUUID(),
      kind: 'rename',
      title: 'Changed',
    }).expect(409, stale);
    await submit({
      ...target,
      operationId: randomUUID(),
      kind: 'delete',
    }).expect(409, stale);
    expect(await receiptCount()).toBe(0);
    expect(await chats()).toEqual([{ id, revision: 1, title: 'Private' }]);
    expect(await db.turn.count({ where: { conversationId: id } })).toBe(1);
    await submit({
      conversationId: id,
      expectedRevision: 1,
      operationId: randomUUID(),
      kind: 'delete',
    }).expect(200);
    expect(await db.turn.count({ where: { conversationId: id } })).toBe(0);
    expect(await receiptCount()).toBe(1);
  });

  it('races an ordinary rename under a separate session on the same revision', async () => {
    const other = await session(a.principal.userId);
    const { id } = await store.create(a.principal, 'Private');
    const [operation, patch] = await Promise.all([
      submit({
        ...create,
        kind: 'rename',
        conversationId: id,
        expectedRevision: 0,
      }),
      request(app.getHttpServer())
        .patch(`/api/conversations/${id}`)
        .auth(other.token, { type: 'bearer' })
        .send({ expectedRevision: 0, title: 'Online' }),
    ]);
    expect([operation.status, patch.status].sort()).toEqual([200, 409]);
    if (operation.status === 409) expect(operation.body).toEqual(stale);
    else
      expect(patch.body).toMatchObject({ statusCode: 409, code: 'CONFLICT' });
    expect(await chats()).toEqual([
      {
        id,
        revision: 1,
        title: operation.status === 200 ? create.title : 'Online',
      },
    ]);
    expect(await receiptCount()).toBe(operation.status === 200 ? 1 : 0);
  });

  it('allows only one winner when a guarded delete races a private turn commit', async () => {
    const other = await session(a.principal.userId);
    const { id } = await store.create(a.principal, 'Private');
    const [remove, turn] = await Promise.all([
      submit({
        operationId: randomUUID(),
        kind: 'delete',
        conversationId: id,
        expectedRevision: 0,
      }),
      store
        .commit(
          other.principal,
          id,
          {
            message: 'Synthetic',
            expectedRevision: 0,
            clientTurnId: randomUUID(),
          },
          { answer: 'Synthetic', outcome: 'answer' },
          'groq-default',
        )
        .catch((error: unknown) => {
          if (error instanceof AccountError) return error.code;
          throw error;
        }),
    ]);
    const pairs = await db.turn.count({ where: { conversationId: id } });
    if (remove.status === 200) {
      expect(['NOT_FOUND', 'CONFLICT']).toContain(turn);
      expect(await chats()).toEqual([]);
      expect(pairs).toBe(0);
      expect(await receiptCount()).toBe(1);
    } else {
      expect(remove.status).toBe(409);
      expect(remove.body).toEqual(stale);
      expect(turn).toBeUndefined();
      expect(await chats()).toEqual([{ id, title: 'Private', revision: 1 }]);
      expect(pairs).toBe(1);
      expect(await receiptCount()).toBe(0);
    }
  });

  it('checks expiry again between guard and receipt replay, then denies the expired bearer', async () => {
    await submit(create).expect(200);
    const apply = store.applyOperation.bind(store);
    const applySpy = jest
      .spyOn(store, 'applyOperation')
      .mockImplementationOnce(async (...args) => {
        await db.session.update({
          where: { id: a.principal.sessionId },
          data: {
            createdAt: new Date(Date.now() - 20000),
            expiresAt: new Date(Date.now() - 10000),
          },
        });
        return apply(...args);
      });
    await submit(create).expect(401, unauthorized);
    await submit({ ...create, operationId: randomUUID() }).expect(
      401,
      unauthorized,
    );
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(await receiptCount()).toBe(1);
    expect(await chats()).toHaveLength(1);
  });

  it('rolls back both writes on failure just before commit and permits an unchanged retry', async () => {
    const transaction = db.$transaction.bind(db);
    let sawBothWrites = false;
    jest.spyOn(db, '$transaction').mockImplementationOnce((work, options) =>
      transaction(async (tx) => {
        await work(tx);
        const row = await tx.conversationOperationReceipt.findUniqueOrThrow({
          where: {
            userId_operationId: {
              userId: a.principal.userId,
              operationId: create.operationId,
            },
          },
        });
        sawBothWrites = !!(await tx.conversation.findUnique({
          where: { id: row.conversationId },
        }));
        // A different unique constraint must fail the transaction, never count as replay.
        await tx.conversation.create({
          data: {
            id: row.conversationId,
            ownerId: a.principal.userId,
            title: 'Duplicate',
          },
        });
      }, options),
    );
    await submit(create).expect(500, {
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: 'An internal error occurred.',
    });
    expect(sawBothWrites).toBe(true);
    expect(await chats()).toEqual([]);
    expect(await receiptCount()).toBe(0);
    await submit(create).expect(200);
    expect(await chats()).toHaveLength(1);
    expect(await receiptCount()).toBe(1);
  });
});
