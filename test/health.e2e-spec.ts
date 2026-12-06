import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import type { AppEnvironment } from '../src/config/environment';
import { validateEnvironment } from '../src/config/environment';
import { configureApp } from '../src/configure-app';
import {
  TEXT_GENERATION_PORT,
  type TextGenerationPort,
} from '../src/modules/chat/application/ports/text-generation.port';

describe.each([
  { name: 'CORS disabled', origin: undefined },
  { name: 'one allowed frontend origin', origin: 'http://localhost:5173' },
])('Health HTTP API ($name)', ({ origin }) => {
  let app: INestApplication<Server>;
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
      .useValue({ get: (key: keyof AppEnvironment) => environment[key] })
      .overrideProvider(TEXT_GENERATION_PORT)
      .useValue({ generate } satisfies TextGenerationPort)
      .compile();

    app = moduleFixture.createNestApplication<INestApplication<Server>>();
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

  it('applies the configured CORS policy without allowing credentials', async () => {
    const response = await request(server)
      .get('/api/health')
      .set('Origin', 'http://localhost:5173')
      .expect(200);

    expect(response.headers['access-control-allow-origin']).toBe(origin);
    expect(
      response.headers['access-control-allow-credentials'],
    ).toBeUndefined();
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
