import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { ConfigService } from '@nestjs/config';
import {
  APPROVED_GEMINI_MODEL,
  APPROVED_GROQ_MODEL,
  type AppEnvironment,
  validateEnvironment,
} from '../src/config/environment';
import { configureApp } from '../src/configure-app';
import {
  MODEL_REGISTRY,
  type ModelRegistryPort,
} from '../src/modules/chat/application/ports/model-registry.port';
import { GroqAdapter } from '../src/modules/llm/adapters/groq.adapter';
import { GeminiAdapter } from '../src/modules/llm/adapters/gemini.adapter';

describe.each([
  { groq: true, gemini: false },
  { groq: false, gemini: true },
  { groq: true, gemini: true },
])(
  'Real composition without provider requests ($groq/$gemini)',
  ({ groq, gemini }) => {
    it('constructs only configured adapters and serves catalog/health without external fetch', async () => {
      // setup-env.ts supplies fake credentials and a fetch implementation that rejects.
      // Unlike chat HTTP tests, this verifies the production adapter factory itself.
      const environment = validateEnvironment({
        DATABASE_URL: 'postgresql://synthetic@127.0.0.1:5434/health_chat_test',
        AUTH_JWT_SECRET: 'ab'.repeat(32),
        ...(groq
          ? { GROQ_API_KEY: 'synthetic', GROQ_MODEL: APPROVED_GROQ_MODEL }
          : {}),
        ...(gemini
          ? { GEMINI_API_KEY: 'synthetic', GEMINI_MODEL: APPROVED_GEMINI_MODEL }
          : {}),
      });
      const module = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(ConfigService)
        .useValue({
          get: (key: keyof AppEnvironment) => environment[key],
          getOrThrow: (key: keyof AppEnvironment) => {
            const value = environment[key];
            if (value === undefined)
              throw new Error(`Missing test setting: ${key}.`);
            return value;
          },
        })
        .compile();
      const app =
        module.createNestApplication<NestExpressApplication<Server>>();
      try {
        configureApp(app);
        await app.init();
        const registry = app.get<ModelRegistryPort>(MODEL_REGISTRY);
        expect(registry.resolve().generator).toBeInstanceOf(
          groq ? GroqAdapter : GeminiAdapter,
        );
        if (groq)
          expect(registry.resolve('groq-default').generator).toBeInstanceOf(
            GroqAdapter,
          );
        if (gemini)
          expect(registry.resolve('gemini-default').generator).toBeInstanceOf(
            GeminiAdapter,
          );
        await request(app.getHttpServer())
          .get('/api/chat/models')
          .expect(200, {
            models: [
              ...(groq
                ? [{ id: 'groq-default', provider: 'groq', label: 'Groq' }]
                : []),
              ...(gemini
                ? [
                    {
                      id: 'gemini-default',
                      provider: 'gemini',
                      label: 'Gemini',
                    },
                  ]
                : []),
            ],
            defaultModelId: groq ? 'groq-default' : 'gemini-default',
          });
        if (!groq || !gemini) {
          await request(app.getHttpServer())
            .post('/api/chat/message')
            .send({
              message: 'Synthetic question.',
              modelId: groq ? 'gemini-default' : 'groq-default',
            })
            .expect(400);
        }
        await request(app.getHttpServer())
          .get('/api/health')
          .expect(200, { status: 'ok' });
        expect(globalThis.fetch).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    });
  },
);
