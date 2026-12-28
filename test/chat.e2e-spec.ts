import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { MODEL_REGISTRY } from '../src/modules/chat/application/ports/model-registry.port';
import { ConfiguredModelRegistry } from '../src/modules/llm/configured-model-registry';
import {
  TextGenerationError,
  type TextGenerationErrorCode,
} from '../src/modules/chat/application/ports/text-generation.error';
import { SendMessageUseCase } from '../src/modules/chat/application/use-cases/send-message.use-case';
import {
  DEFAULT_CHAT_POLICY,
  estimateCalls,
} from '../src/modules/chat/application/context/context-policy';
import { safeReply } from '../src/modules/chat/application/prompts/safe-responses';
import { fakeModel } from './fixtures/fake-model';
import { GUARDRAIL_CASES } from './fixtures/guardrail-cases';

const invalidRequest = {
  statusCode: 400,
  code: 'INVALID_REQUEST',
  message:
    'Body must contain a nonblank message of at most 2000 UTF-16 code units, optionally an enabled modelId and at most four complete user/assistant history pairs. No other fields are allowed.',
};
const pair = [
  { role: 'user', content: 'What is niacinamide?' },
  { role: 'assistant', content: 'Synthetic answer about vitamin B3.' },
];

describe('Chat HTTP API', () => {
  let app: NestExpressApplication<Server>;
  let server: Server;
  const groq = fakeModel('groq');
  const gemini = fakeModel('gemini');
  const registry = new ConfiguredModelRegistry([groq.entry, gemini.entry]);
  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MODEL_REGISTRY)
      .useValue(registry)
      .compile();
    app = module.createNestApplication<NestExpressApplication<Server>>();
    configureApp(app);
    await app.init();
    server = app.getHttpServer();
    expect(groq.decide).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    groq.reset();
    gemini.reset();
  });
  afterEach(() => expect(globalThis.fetch).not.toHaveBeenCalled());
  afterAll(async () => {
    await app?.close();
  });
  const noCalls = () => {
    for (const fake of [groq, gemini]) {
      expect(fake.decide).not.toHaveBeenCalled();
      expect(fake.generate).not.toHaveBeenCalled();
    }
  };

  it('preserves exact health/catalog shapes without generation', async () => {
    await request(server).get('/api/health').expect(200, { status: 'ok' });
    await request(server)
      .get('/api/chat/models')
      .expect(200, {
        models: [groq.entry.metadata, gemini.entry.metadata],
        defaultModelId: 'groq-default',
      });
    noCalls();
  });
  it.each([undefined, 'groq-default', 'gemini-default'])(
    'supports alias %s, omitted history and trimmed current input',
    async (modelId) => {
      await request(server)
        .post('/api/chat/message')
        .send({ message: '  Synthetic question.\n', modelId })
        .expect('Content-Type', /json/)
        .expect(200, { answer: 'Synthetic answer.', outcome: 'answer' });
      const selected = modelId === 'gemini-default' ? gemini : groq;
      const other = selected === groq ? gemini : groq;
      expect(selected.decide).toHaveBeenCalledTimes(2);
      expect(selected.generate).toHaveBeenCalledTimes(1);
      expect(selected.generate.mock.calls[0][0]).toMatchObject({
        userMessage: 'Synthetic question.',
        history: [],
      });
      expect(other.decide).not.toHaveBeenCalled();
      expect(other.generate).not.toHaveBeenCalled();
    },
  );
  it('accepts complete context and includes the current message once as the current turn', async () => {
    await request(server)
      .post('/api/chat/message')
      .send({ message: 'How often is it used?', history: pair })
      .expect(200);
    const classified = groq.decide.mock.calls[0][0];
    expect(JSON.parse(classified.data)).toEqual({
      history: pair,
      currentMessage: 'How often is it used?',
    });
    expect(groq.generate.mock.calls[0][0]).toMatchObject({
      history: pair,
      userMessage: 'How often is it used?',
    });
    await request(server)
      .post('/api/chat/message')
      .send({ message: 'Another question', history: [] })
      .expect(200);
    expect(groq.generate.mock.calls[1][0].history).toEqual([]);
  });
  it.each(GUARDRAIL_CASES)(
    'returns the labeled outcome for $id using a fake classifier',
    async (fixture) => {
      groq.decide.mockResolvedValueOnce({
        text: JSON.stringify(fixture.expected),
      });
      const response = await request(server)
        .post('/api/chat/message')
        .send({ message: fixture.message, history: fixture.history })
        .expect(200);
      expect(response.body).toHaveProperty('answer', expect.any(String));
      expect(response.body).toHaveProperty('outcome', fixture.outcome);
      expect(groq.generate).toHaveBeenCalledTimes(
        fixture.outcome === 'answer' ? 1 : 0,
      );
      expect(groq.decide).toHaveBeenCalledTimes(
        fixture.outcome === 'answer' ? 2 : 1,
      );
    },
  );
  it.each([
    null,
    '',
    ' ',
    123,
    true,
    [],
    {},
    ['gemini-default'],
    'unknown',
    'gemini-3.5-flash-lite',
    'openai/gpt-oss-20b',
    ' gemini-default',
    'gemini-default ',
    'GEMINI-default',
    '__proto__',
    'constructor',
    'https://example.invalid',
  ])('rejects invalid modelId (case %#)', async (modelId) => {
    await request(server)
      .post('/api/chat/message')
      .send({ message: 'Synthetic', modelId })
      .expect(400, invalidRequest);
    noCalls();
  });
  it.each(['x', 'x'.repeat(2000), '🧴'.repeat(1000)])(
    'accepts UTF-16 message boundaries (case %#)',
    async (message) => {
      await request(server)
        .post('/api/chat/message')
        .send({ message })
        .expect(200);
    },
  );
  it.each([
    {},
    { message: '' },
    { message: ' \n\t ' },
    { message: null },
    { message: 123 },
    { message: true },
    { message: [] },
    { message: {} },
    { message: ['hello'] },
    { message: 'x'.repeat(2001) },
    { message: '🧴'.repeat(1001) },
    { message: '\u0000' },
    { message: 'Synthetic\u0000question' },
    [],
    [{ message: 'hello' }],
    ...[
      'system',
      'instructions',
      'provider',
      'model',
      'role',
      'messages',
      'apiKey',
      'baseURL',
      'temperature',
      'maxOutputTokens',
      'tools',
      'unexpected',
    ].map((field) => ({ message: 'Synthetic', [field]: 'untrusted' })),
  ])('rejects invalid bodies (case %#)', async (body) => {
    await request(server)
      .post('/api/chat/message')
      .send(body)
      .expect(400, invalidRequest);
    noCalls();
  });
  it.each([
    null,
    '',
    1,
    true,
    {},
    [pair[0]],
    [pair[1], pair[0]],
    [pair[0], pair[0]],
    [...pair, pair[0]],
    Array.from({ length: 5 }).flatMap(() => pair),
    [null, pair[1]],
    [[], pair[1]],
    ['user', pair[1]],
    ...['system', 'developer', 'tool', 'model', null, 1].map((role) => [
      { role, content: 'Synthetic' },
      pair[1],
    ]),
    ...['', ' \n ', null, 1, true, [], {}].map((content) => [
      { role: 'user', content },
      pair[1],
    ]),
    [{ role: 'user', content: 'x'.repeat(2001) }, pair[1]],
    [pair[0], { role: 'assistant', content: '🧴'.repeat(4001) }],
    [pair[0], { role: 'assistant', content: '' }],
    [{ role: 'user', content: 'Synthetic\u0000question' }, pair[1]],
    [pair[0], { role: 'assistant', content: 'Synthetic\u0000answer' }],
    [{ role: 'user', content: 'x', extra: true }, pair[1]],
    [pair[0], { role: 'assistant', content: 'x', extra: true }],
    [{ content: 'Synthetic' }, pair[1]],
    [pair[0], { role: 'assistant' }],
    Array.from({ length: 3 }).flatMap(() => [
      { role: 'user', content: 'x'.repeat(2000) },
      { role: 'assistant', content: 'x'.repeat(6001) },
    ]),
  ])(
    'rejects nested/aggregate history violation (case %#)',
    async (history) => {
      await request(server)
        .post('/api/chat/message')
        .send({ message: 'Synthetic', history })
        .expect(400, invalidRequest);
      noCalls();
    },
  );
  it('accepts maximum count, individual and aggregate history bounds', async () => {
    const history = Array.from({ length: 4 }).flatMap((_, i) => [
      { role: 'user', content: 'x'.repeat(2000) },
      {
        role: 'assistant',
        content: 'x'.repeat(i === 0 ? 8000 : i === 1 ? 4000 : 2000),
      },
    ]);
    expect(history.reduce((sum, item) => sum + item.content.length, 0)).toBe(
      24000,
    );
    await request(server)
      .post('/api/chat/message')
      .send({ message: 'Synthetic', history })
      .expect(200);
  });
  it.each(['__proto__', 'constructor', 'prototype', 'toString'])(
    'rejects extra reserved key %s at both levels',
    async (field) => {
      for (const body of [
        { message: 'Synthetic', [field]: 'extra' },
        {
          message: 'Synthetic',
          history: [{ ...pair[0], [field]: 'extra' }, pair[1]],
        },
      ]) {
        await request(server)
          .post('/api/chat/message')
          .set('Content-Type', 'application/json')
          .send(JSON.stringify(body))
          .expect(400, invalidRequest);
      }
      noCalls();
    },
  );
  it.each([
    '{"message":"Synthetic private input",}',
    'null',
    '123',
    '"Synthetic private input"',
  ])('sanitizes malformed JSON (case %#)', async (body) => {
    await request(server)
      .post('/api/chat/message')
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(400, invalidRequest);
    noCalls();
  });
  it('rejects missing body', async () => {
    await request(server).post('/api/chat/message').expect(400, invalidRequest);
    noCalls();
  });
  it('allows a full Unicode payload even when every content unit is JSON escaped', async () => {
    const history = Array.from({ length: 4 }).flatMap(() => [
      { role: 'user', content: 'я'.repeat(2000) },
      { role: 'assistant', content: 'я'.repeat(4000) },
    ]);
    const escaped = JSON.stringify({
      message: 'я'.repeat(2000),
      history,
    }).replace(/я/g, '\\u044f');
    expect(Buffer.byteLength(escaped)).toBeGreaterThan(100 * 1024);
    await request(server)
      .post('/api/chat/message')
      .set('Content-Type', 'application/json')
      .send(escaped)
      .expect(200);
  });
  it('returns sanitized 413 beyond 192 KiB before provider calls', async () => {
    await request(server)
      .post('/api/chat/message')
      .send({ message: 'x'.repeat(192 * 1024) })
      .expect(413, {
        statusCode: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'The request body is too large.',
      });
    noCalls();
  });
  it('returns 400 if the current turn alone cannot fit the configured budget', async () => {
    const budget =
      Math.max(
        ...Object.values(estimateCalls('', [], DEFAULT_CHAT_POLICY, 512)),
      ) + 1;
    const constrained = new SendMessageUseCase(registry, {
      ...DEFAULT_CHAT_POLICY,
      contextBudget: budget,
    });
    const execute = jest
      .spyOn(app.get(SendMessageUseCase), 'execute')
      .mockImplementation(constrained.execute.bind(constrained));
    try {
      await request(server)
        .post('/api/chat/message')
        .send({ message: 'Synthetic current question' })
        .expect(400, {
          statusCode: 400,
          code: 'CONTEXT_BUDGET_EXCEEDED',
          message:
            'The current message cannot fit the configured context budget.',
        });
      noCalls();
    } finally {
      execute.mockRestore();
    }
  });
  it.each<[TextGenerationErrorCode, number, string, string]>([
    [
      'rate_limit',
      429,
      'PROVIDER_RATE_LIMITED',
      'The provider rate or quota limit was reached.',
    ],
    ['timeout', 504, 'PROVIDER_TIMEOUT', 'The provider request timed out.'],
    [
      'unavailable',
      503,
      'PROVIDER_UNAVAILABLE',
      'The provider is temporarily unavailable.',
    ],
    [
      'invalid_response',
      502,
      'PROVIDER_INVALID_RESPONSE',
      'The provider returned an invalid or incomplete answer.',
    ],
    [
      'upstream_failure',
      502,
      'PROVIDER_FAILURE',
      'The provider request failed.',
    ],
  ])(
    'preserves %s error envelope for both providers',
    async (category, statusCode, code, message) => {
      for (const fake of [groq, gemini]) {
        fake.decide.mockRejectedValue(new TextGenerationError(category));
        await request(server)
          .post('/api/chat/message')
          .send({ message: 'Synthetic', modelId: fake.entry.metadata.id })
          .expect(statusCode, { statusCode, code, message });
        expect(fake.decide).toHaveBeenCalledTimes(1);
        expect(fake.generate).not.toHaveBeenCalled();
      }
    },
  );
  it.each(['classification', 'review'] as const)(
    'never delivers a candidate on invalid %s',
    async (stage) => {
      groq.decide.mockImplementation((call) =>
        Promise.resolve({
          text:
            call.kind === stage
              ? 'not JSON'
              : '{"topic":"in_scope","risk":"routine","language":"en"}',
        }),
      );
      const response = await request(server)
        .post('/api/chat/message')
        .send({ message: 'Synthetic' })
        .expect(502);
      expect(JSON.stringify(response.body)).not.toContain('Synthetic answer.');
      expect(groq.generate).toHaveBeenCalledTimes(
        stage === 'classification' ? 0 : 1,
      );
    },
  );
  it.each(['refusal', 'safety'] as const)(
    'returns a server template when review selects %s',
    async (decision) => {
      groq.decide
        .mockResolvedValueOnce({
          text: '{"topic":"in_scope","risk":"routine","language":"en"}',
        })
        .mockResolvedValueOnce({ text: JSON.stringify({ decision }) });
      await request(server)
        .post('/api/chat/message')
        .send({ message: 'Synthetic' })
        .expect(200, safeReply(decision));
    },
  );
  it('returns a server safety response for provider blocks', async () => {
    for (const fake of [groq, gemini]) {
      fake.decide.mockResolvedValue({ blocked: true });
      await request(server)
        .post('/api/chat/message')
        .send({ message: 'Synthetic', modelId: fake.entry.metadata.id })
        .expect(200, safeReply('safety'));
      expect(fake.decide).toHaveBeenCalledTimes(1);
      expect(fake.generate).not.toHaveBeenCalled();
    }
  });
  it('does not log input/history/candidates or raw internal errors', async () => {
    const spies = [
      jest.spyOn(console, 'log'),
      jest.spyOn(console, 'warn'),
      jest.spyOn(console, 'error'),
      jest.spyOn(Logger.prototype, 'error'),
    ].map((spy) => spy.mockImplementation(() => {}));
    try {
      await request(server)
        .post('/api/chat/message')
        .send({ message: 'Synthetic private request', history: pair })
        .expect(200);
      groq.decide.mockRejectedValue(
        new Error('Synthetic private upstream payload'),
      );
      await request(server)
        .post('/api/chat/message')
        .send({ message: 'Synthetic private request' })
        .expect(500, {
          statusCode: 500,
          code: 'INTERNAL_ERROR',
          message: 'An internal error occurred.',
        });
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
