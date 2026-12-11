import { MODEL_REGISTRY } from '../src/modules/chat/application/ports/model-registry.port';
import { ConfiguredModelRegistry } from '../src/modules/llm/configured-model-registry';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import {
  TextGenerationError,
  type TextGenerationErrorCode,
} from '../src/modules/chat/application/ports/text-generation.error';
import { type TextGenerationPort } from '../src/modules/chat/application/ports/text-generation.port';
import { HEALTH_BEAUTY_SYSTEM_PROMPT } from '../src/modules/chat/application/prompts/health-beauty.prompt';
import { PROVIDER_BLOCK_ANSWER } from '../src/modules/chat/application/prompts/provider-block.response';

const invalidRequest = {
  statusCode: 400,
  code: 'INVALID_REQUEST',
  message:
    'Body must contain message: a string of 1 to 2000 characters after trimming, and optionally modelId: an enabled catalog ID. No other fields are allowed.',
};

describe('Chat HTTP API', () => {
  let app: INestApplication<Server>;
  let server: Server;
  const generate = jest.fn<
    ReturnType<TextGenerationPort['generate']>,
    Parameters<TextGenerationPort['generate']>
  >();
  const geminiGenerate = jest.fn<
    ReturnType<TextGenerationPort['generate']>,
    Parameters<TextGenerationPort['generate']>
  >();

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MODEL_REGISTRY)
      .useValue(
        new ConfiguredModelRegistry([
          {
            metadata: { id: 'groq-default', provider: 'groq', label: 'Groq' },
            generator: { generate },
          },
          {
            metadata: {
              id: 'gemini-default',
              provider: 'gemini',
              label: 'Gemini',
            },
            generator: { generate: geminiGenerate },
          },
        ]),
      )
      .compile();
    app = moduleFixture.createNestApplication<INestApplication<Server>>();
    configureApp(app);
    await app.init();
    server = app.getHttpServer();
    expect(generate).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    generate.mockReset();
    generate.mockResolvedValue({ text: 'Synthetic answer.' });
    geminiGenerate.mockReset();
    geminiGenerate.mockResolvedValue({ text: 'Synthetic Gemini answer.' });
  });
  afterEach(() => expect(globalThis.fetch).not.toHaveBeenCalled());
  afterAll(async () => {
    await app?.close();
  });

  it('lists exactly the safe catalog and default without generation', async () => {
    await request(server)
      .get('/api/chat/models')
      .expect(200, {
        models: [
          { id: 'groq-default', provider: 'groq', label: 'Groq' },
          { id: 'gemini-default', provider: 'gemini', label: 'Gemini' },
        ],
        defaultModelId: 'groq-default',
      });
    expect(generate).not.toHaveBeenCalled();
    expect(geminiGenerate).not.toHaveBeenCalled();
  });

  it.each(['groq-default', 'gemini-default'])(
    'routes explicit alias %s to exactly one provider',
    async (modelId) => {
      await request(server)
        .post('/api/chat/message')
        .send({ message: '  Synthetic question.  ', modelId })
        .expect(200, {
          answer:
            modelId === 'groq-default'
              ? 'Synthetic answer.'
              : 'Synthetic Gemini answer.',
        });
      const selected = modelId === 'groq-default' ? generate : geminiGenerate;
      const other = modelId === 'groq-default' ? geminiGenerate : generate;
      expect(selected).toHaveBeenCalledTimes(1);
      expect(selected).toHaveBeenCalledWith({
        systemPrompt: HEALTH_BEAUTY_SYSTEM_PROMPT,
        userMessage: 'Synthetic question.',
      });
      expect(other).not.toHaveBeenCalled();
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
  ])(
    'rejects invalid modelId without generation (case %#)',
    async (modelId) => {
      await request(server)
        .post('/api/chat/message')
        .send({ message: 'Synthetic question.', modelId })
        .expect(400, invalidRequest);
      expect(generate).not.toHaveBeenCalled();
      expect(geminiGenerate).not.toHaveBeenCalled();
    },
  );

  it.each(['groq-default', 'gemini-default'])(
    'returns the server safe response for an explicit block from %s',
    async (modelId) => {
      const selected = modelId === 'groq-default' ? generate : geminiGenerate;
      selected.mockResolvedValue({ blocked: true });
      await request(server)
        .post('/api/chat/message')
        .send({ message: 'Synthetic question.', modelId })
        .expect(200, { answer: PROVIDER_BLOCK_ANSWER });
      expect(selected).toHaveBeenCalledTimes(1);
      expect(
        modelId === 'groq-default' ? geminiGenerate : generate,
      ).not.toHaveBeenCalled();
    },
  );

  it('trims input and returns exactly HTTP 200 and an answer', async () => {
    await request(server)
      .post('/api/chat/message')
      .send({ message: '  What is a moisturizer?\n' })
      .expect('Content-Type', /json/)
      .expect(200, { answer: 'Synthetic answer.' });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledWith({
      systemPrompt: HEALTH_BEAUTY_SYSTEM_PROMPT,
      userMessage: 'What is a moisturizer?',
    });
  });

  it.each(['x', 'x'.repeat(2000), '🧴'.repeat(2000)])(
    'accepts character boundaries (case %#)',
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
    { message: '🧴'.repeat(2001) },
    [],
    [{ message: 'hello' }],
    ...[
      'system',
      'instructions',
      'provider',
      'model',
      'role',
      'messages',
      'history',
      'apiKey',
      'baseURL',
      'temperature',
      'maxOutputTokens',
      'tools',
      'unexpected',
    ].map((field) => ({
      message: 'Synthetic question.',
      [field]: 'Synthetic untrusted value.',
    })),
  ])(
    'rejects invalid bodies without calling the port (case %#)',
    async (body) => {
      await request(server)
        .post('/api/chat/message')
        .send(body)
        .expect(400, invalidRequest);
      expect(generate).not.toHaveBeenCalled();
      expect(geminiGenerate).not.toHaveBeenCalled();
    },
  );

  it.each([
    '{"message":"Synthetic private input",}',
    'null',
    '123',
    '"Synthetic private input"',
  ])('sanitizes malformed or primitive JSON (case %#)', async (body) => {
    await request(server)
      .post('/api/chat/message')
      .set('Content-Type', 'application/json')
      .send(body)
      .expect(400, invalidRequest);
    expect(generate).not.toHaveBeenCalled();
  });

  it('rejects a missing body', async () => {
    await request(server).post('/api/chat/message').expect(400, invalidRequest);
    expect(generate).not.toHaveBeenCalled();
  });

  it.each(['__proto__', 'constructor', 'prototype', 'toString'])(
    'rejects reserved extra field %s before transformation',
    async (field) => {
      const body = JSON.stringify({
        message: 'Synthetic question.',
        [field]: 'Synthetic extra value.',
      });
      await request(server)
        .post('/api/chat/message')
        .set('Content-Type', 'application/json')
        .send(body)
        .expect(400, invalidRequest);
      expect(generate).not.toHaveBeenCalled();
    },
  );

  it('bounds the HTTP body at the existing Express parser limit', async () => {
    await request(server)
      .post('/api/chat/message')
      .send({ message: 'x'.repeat(110000) })
      .expect(413, {
        statusCode: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: 'The request body is too large.',
      });
    expect(generate).not.toHaveBeenCalled();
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
    'maps %s to the public HTTP error',
    async (category, statusCode, code, message) => {
      for (const modelId of ['groq-default', 'gemini-default']) {
        generate.mockClear();
        geminiGenerate.mockClear();
        const selected = modelId === 'groq-default' ? generate : geminiGenerate;
        selected.mockRejectedValue(new TextGenerationError(category));
        await request(server)
          .post('/api/chat/message')
          .send({ message: 'Synthetic question.', modelId })
          .expect(statusCode, { statusCode, code, message });
        expect(selected).toHaveBeenCalledTimes(1);
        expect(
          modelId === 'groq-default' ? geminiGenerate : generate,
        ).not.toHaveBeenCalled();
      }
    },
  );

  it('does not expose unexpected internal error content', async () => {
    generate.mockRejectedValue(
      new Error('Synthetic private internal content.'),
    );
    await request(server)
      .post('/api/chat/message')
      .send({ message: 'Synthetic question.' })
      .expect(500, {
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'An internal error occurred.',
      });
  });

  it('preserves stateless calls and the health response', async () => {
    await request(server)
      .post('/api/chat/message')
      .send({ message: 'First synthetic question.' })
      .expect(200);
    await request(server)
      .post('/api/chat/message')
      .send({ message: 'Second synthetic question.' })
      .expect(200);
    expect(generate).toHaveBeenLastCalledWith({
      systemPrompt: HEALTH_BEAUTY_SYSTEM_PROMPT,
      userMessage: 'Second synthetic question.',
    });
    await request(server).get('/api/health').expect(200, { status: 'ok' });
    expect(generate).toHaveBeenCalledTimes(2);
  });
});
