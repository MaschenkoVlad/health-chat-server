import { MODEL_REGISTRY } from '../src/modules/chat/application/ports/model-registry.port';
import { ConfiguredModelRegistry } from '../src/modules/llm/configured-model-registry';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import type { AppEnvironment } from '../src/config/environment';
import { validateEnvironment } from '../src/config/environment';
import { configureApp } from '../src/configure-app';
import { type TextGenerationPort } from '../src/modules/chat/application/ports/text-generation.port';

describe.each([
  { name: 'CORS disabled', origin: undefined },
  { name: 'one allowed frontend origin', origin: 'http://localhost:5173' },
])('Health HTTP API ($name)', ({ origin }) => {
  let app: NestExpressApplication<Server>;
  let server: Server;
  const generate = jest.fn<
    ReturnType<TextGenerationPort['generate']>,
    Parameters<TextGenerationPort['generate']>
  >();

  beforeAll(async () => {
    const environment = validateEnvironment({
      ...process.env,
      FRONTEND_ORIGIN: origin,
    });
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ConfigService)
      .useValue({
        get: (key: keyof AppEnvironment) => environment[key],
        getOrThrow: (key: keyof AppEnvironment) => environment[key],
      })
      .overrideProvider(MODEL_REGISTRY)
      .useValue(
        new ConfiguredModelRegistry([
          {
            metadata: { id: 'groq-default', provider: 'groq', label: 'Groq' },
            generator: { generate, stream: jest.fn() },
            decisions: { decide: jest.fn() },
            timeoutMs: 20000,
            maxOutputTokens: 512,
          },
        ]),
      )
      .compile();

    app = moduleFixture.createNestApplication<NestExpressApplication<Server>>();
    configureApp(app);
    await app.init();
    server = app.getHttpServer();
  });

  afterAll(async () => {
    expect(generate).not.toHaveBeenCalled();
    await app?.close();
  });

  it('GET /api/health returns the public liveness contract', async () => {
    await request(server)
      .get('/api/health')
      .expect('Content-Type', /json/)
      .expect(200, { status: 'ok' });
  });

  it.each(['/', '/health', '/api'])(
    'does not expose a demo or unprefixed route at %s',
    async (path) => {
      await request(server).get(path).expect(404);
    },
  );

  it('allows credentials only for the configured browser origin', async () => {
    const response = await request(server)
      .get('/api/health')
      .set('Origin', 'http://localhost:5173')
      .expect(200);

    expect(response.headers['access-control-allow-origin']).toBe(origin);
    expect(response.headers['access-control-allow-credentials']).toBe(
      origin ? 'true' : undefined,
    );
  });

  it('does not grant CORS access to another origin', async () => {
    const response = await request(server)
      .get('/api/health')
      .set('Origin', 'http://untrusted.example')
      .expect(200);

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect(
      response.headers['access-control-allow-credentials'],
    ).toBeUndefined();
  });
});
