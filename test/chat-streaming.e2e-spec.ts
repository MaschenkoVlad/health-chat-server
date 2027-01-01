import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  request as httpRequest,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { MODEL_REGISTRY } from '../src/modules/chat/application/ports/model-registry.port';
import { ConfiguredModelRegistry } from '../src/modules/llm/configured-model-registry';
import { fakeModel } from './fixtures/fake-model';
import {
  TextGenerationError,
  TurnCancelledError,
} from '../src/modules/chat/application/ports/text-generation.error';

/** Decodes complete local test responses; the production browser needs incremental parsing. */
function events(text: string): { event: string; data: unknown }[] {
  expect(text.endsWith('\n\n')).toBe(true);
  return text
    .slice(0, -2)
    .split('\n\n')
    .map((frame) => {
      const lines = frame.split('\n');
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatch(/^event: /);
      expect(lines[1]).toMatch(/^data: /);
      return {
        event: lines[0].slice(7),
        data: JSON.parse(lines[1].slice(6)) as unknown,
      };
    });
}

describe('Reviewed SSE HTTP contract', () => {
  let app: NestExpressApplication<Server>;
  let server: Server;
  const fake = fakeModel('gemini');
  let sabotageWrite = false;
  let lastResponse: ServerResponse | undefined;
  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MODEL_REGISTRY)
      .useValue(new ConfiguredModelRegistry([fake.entry]))
      .compile();
    app = module.createNestApplication<NestExpressApplication<Server>>();
    app.use((_req: unknown, res: ServerResponse, next: () => void) => {
      lastResponse = res;
      if (sabotageWrite) {
        const write = res.write.bind(res);
        let calls = 0;
        jest.spyOn(res, 'write').mockImplementation((chunk: unknown) => {
          if (++calls === 2)
            throw new Error('Synthetic private transport failure');
          return write(chunk);
        });
      }
      next();
    });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer();
  });
  beforeEach(() => {
    fake.reset();
    sabotageWrite = false;
  });
  afterAll(async () => {
    await app?.close();
  });
  const post = () =>
    request(server)
      .post('/api/chat/message')
      .set('Accept', 'text/event-stream');

  it.each([
    undefined,
    'application/json',
    '*/*',
    'text/event-stream;q=0, application/json',
    'application/json;q=0.9, text/event-stream;q=0.2',
  ])('preserves JSON for %s', async (accept) => {
    const call = request(server).post('/api/chat/message');
    if (accept) call.set('Accept', accept);
    await call
      .send({ message: 'Synthetic' })
      .expect('Content-Type', /json/)
      .expect(200, { answer: 'Synthetic answer.', outcome: 'answer' });
    expect(fake.generate).toHaveBeenCalledTimes(1);
    expect(fake.stream).not.toHaveBeenCalled();
  });
  it('frames exact ordered chunks with Unicode, CRLF, and event-looking text', async () => {
    const chunks = ['Привет 🌿\r\n', 'event: error\ndata: {}'];
    fake.stream.mockImplementation(async function* () {
      await Promise.resolve();
      for (const text of chunks) yield { type: 'delta', text };
      yield { type: 'complete' };
    });
    const response = await post()
      .send({ message: 'Synthetic', history: [] })
      .expect(200)
      .expect('Content-Type', 'text/event-stream; charset=utf-8')
      .expect('Cache-Control', 'no-cache, no-transform')
      .expect('X-Accel-Buffering', 'no')
      .expect('Vary', /Accept/);
    const parsed = events(response.text);
    expect(parsed).toEqual([
      {
        event: 'start',
        data: {
          requestId: expect.stringMatching(/^[a-f0-9-]{36}$/) as unknown,
          modelId: 'gemini-default',
        },
      },
      ...chunks.map((text) => ({ event: 'delta', data: { text } })),
      { event: 'complete', data: { outcome: 'answer' } },
    ]);
    expect(fake.generate).not.toHaveBeenCalled();
  });
  it.each([
    'text/plain',
    'text/event-stream;q=0',
    'text/*',
    'text/event-stream;q=bogus',
    'application/json;q=0, */*;q=1',
  ])('returns sanitized 406 for %s', async (accept) => {
    const response = await request(server)
      .post('/api/chat/message')
      .set('Accept', accept)
      .send({ message: 'Synthetic' })
      .expect(406)
      .expect('Content-Type', /json/);
    expect(response.body).toMatchObject({
      code: 'NOT_ACCEPTABLE',
      statusCode: 406,
    });
    expect(fake.decide).not.toHaveBeenCalled();
  });
  it.each([
    { message: '' },
    { message: 'Synthetic', modelId: 'unknown' },
    { message: 'Synthetic', systemPrompt: 'private' },
    { message: 'Synthetic', history: [{ role: 'system', content: 'private' }] },
  ])('validates before headers (%#)', async (body) => {
    await post().send(body).expect(400).expect('Content-Type', /json/);
    expect(fake.decide).not.toHaveBeenCalled();
  });
  it('preserves body-parser 413', async () => {
    await post()
      .send({ message: 'x'.repeat(193 * 1024) })
      .expect(413)
      .expect('Content-Type', /json/);
    expect(fake.decide).not.toHaveBeenCalled();
  });
  it.each([
    ['rate_limit', 429],
    ['timeout', 504],
    ['invalid_response', 502],
    ['unavailable', 503],
    ['upstream_failure', 502],
  ] as const)('preserves pre-stream %s HTTP errors', async (code, status) => {
    fake.stream.mockImplementation(async function* () {
      await Promise.resolve();
      yield { type: 'delta', text: 'private candidate' };
      throw new TextGenerationError(code);
    });
    const response = await post()
      .send({ message: 'Synthetic' })
      .expect(status)
      .expect('Content-Type', /json/);
    expect(response.text).not.toContain('private');
    expect(response.text).not.toContain('event:');
  });
  it.each(['refusal', 'safety', 'clarification'] as const)(
    'emits a single safe delta for %s',
    async (outcome) => {
      const decision =
        outcome === 'refusal'
          ? { topic: 'out_of_scope', risk: 'routine', language: 'en' }
          : outcome === 'safety'
            ? { topic: 'in_scope', risk: 'urgent', language: 'en' }
            : { topic: 'unclear', risk: 'routine', language: 'en' };
      fake.decide.mockResolvedValueOnce({ text: JSON.stringify(decision) });
      const response = await post().send({ message: 'Synthetic' }).expect(200);
      expect(events(response.text)).toEqual([
        { event: 'start', data: expect.any(Object) as unknown },
        { event: 'delta', data: { text: expect.any(String) as unknown } },
        { event: 'complete', data: { outcome } },
      ]);
      expect(fake.stream).not.toHaveBeenCalled();
    },
  );
  it('emits one sanitized error after headers with no complete', async () => {
    sabotageWrite = true;
    const response = await post().send({ message: 'Synthetic' }).expect(200);
    expect(events(response.text)).toEqual([
      { event: 'start', data: expect.any(Object) as unknown },
      {
        event: 'error',
        data: {
          code: 'STREAM_FAILURE',
          message: 'The response stream failed.',
        },
      },
    ]);
  });
  it('closes an independently cancelled SDK turn instead of leaving HTTP pending', async () => {
    fake.stream.mockImplementation(async function* () {
      await Promise.resolve();
      yield { type: 'delta', text: 'private' };
      throw new TurnCancelledError();
    });
    await expect(post().send({ message: 'Synthetic' })).rejects.toThrow();
    expect(fake.stream).toHaveBeenCalledTimes(1);
    expect(fake.decide).toHaveBeenCalledTimes(1);
    expect(lastResponse?.headersSent).toBe(false);
    expect(lastResponse?.destroyed).toBe(true);
  });
  it.each(['classification', 'generation', 'review'] as const)(
    'disconnect during %s aborts local work before any headers',
    async (stage) => {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let aborted!: () => void;
      const stopped = new Promise<void>((resolve) => {
        aborted = resolve;
      });
      const pending = (signal?: AbortSignal) => {
        signal?.addEventListener('abort', aborted, { once: true });
        entered();
        return new Promise<never>(() => {});
      };
      if (stage === 'generation')
        fake.stream.mockImplementation((req) => ({
          [Symbol.asyncIterator]: () => ({
            next: () => pending(req.signal),
            return: () => Promise.resolve({ done: true, value: undefined }),
          }),
        }));
      else
        fake.decide.mockImplementation((req) =>
          req.kind === stage
            ? pending(req.signal)
            : Promise.resolve({
                text: '{"topic":"in_scope","risk":"routine","language":"en"}',
              }),
        );
      const address = server.address() as AddressInfo;
      const client = httpRequest({
        hostname: '127.0.0.1',
        port: address.port,
        path: '/api/chat/message',
        method: 'POST',
        headers: {
          Accept: 'text/event-stream',
          'Content-Type': 'application/json',
        },
      });
      client.on('error', () => {});
      client.end(JSON.stringify({ message: 'Synthetic' }));
      await started;
      expect(lastResponse?.headersSent).toBe(false);
      const write = jest.spyOn(lastResponse!, 'write');
      client.destroy();
      await stopped;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(write).not.toHaveBeenCalled();
      expect(fake.generate).not.toHaveBeenCalled();
    },
  );
});
