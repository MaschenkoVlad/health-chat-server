import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/configure-app';
import { TEXT_GENERATION_PORT } from '../src/modules/chat/application/ports/text-generation.port';
import { GroqAdapter } from '../src/modules/llm/adapters/groq.adapter';

describe('Real composition without provider requests', () => {
  it('constructs the configured SDK adapter and serves health without external fetch', async () => {
    // setup-env.ts supplies fake credentials and a fetch implementation that rejects.
    // Unlike chat HTTP tests, this verifies the production adapter factory itself.
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = module.createNestApplication<INestApplication<Server>>();
    try {
      configureApp(app);
      await app.init();
      expect(app.get<unknown>(TEXT_GENERATION_PORT)).toBeInstanceOf(
        GroqAdapter,
      );
      await request(app.getHttpServer())
        .get('/api/health')
        .expect(200, { status: 'ok' });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
