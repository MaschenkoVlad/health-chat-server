import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { AppEnvironment } from '../../config/environment';
import { GroqAdapter } from '../llm/adapters/groq.adapter';
import {
  TEXT_GENERATION_PORT,
  type TextGenerationPort,
} from './application/ports/text-generation.port';
import { SendMessageUseCase } from './application/use-cases/send-message.use-case';
import { ChatController } from './presentation/controllers/chat.controller';

/** Composition boundary: binds the sole outbound token and builds a plain use case.
 * @see docs/architecture/overview.md
 * @see test/chat.e2e-spec.ts
 */
@Module({
  imports: [ConfigModule],
  controllers: [ChatController],
  providers: [
    {
      provide: TEXT_GENERATION_PORT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppEnvironment>): TextGenerationPort =>
        new GroqAdapter({
          GROQ_API_KEY: config.getOrThrow('GROQ_API_KEY', { infer: true }),
          GROQ_MODEL: config.getOrThrow('GROQ_MODEL', { infer: true }),
          GROQ_TIMEOUT_MS: config.getOrThrow('GROQ_TIMEOUT_MS', {
            infer: true,
          }),
          GROQ_MAX_OUTPUT_TOKENS: config.getOrThrow('GROQ_MAX_OUTPUT_TOKENS', {
            infer: true,
          }),
        }),
    },
    {
      provide: SendMessageUseCase,
      inject: [TEXT_GENERATION_PORT],
      useFactory: (generator: TextGenerationPort) =>
        new SendMessageUseCase(generator),
    },
  ],
})
export class ChatModule {}
