import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { AppEnvironment } from '../../config/environment';
import { GroqAdapter } from '../llm/adapters/groq.adapter';
import { GeminiAdapter } from '../llm/adapters/gemini.adapter';
import {
  ConfiguredModelRegistry,
  type ConfiguredModel,
} from '../llm/configured-model-registry';
import {
  MODEL_REGISTRY,
  type ModelRegistryPort,
} from './application/ports/model-registry.port';
import { SendMessageUseCase } from './application/use-cases/send-message.use-case';
import { ListModelsUseCase } from './application/use-cases/list-models.use-case';
import { ChatController } from './presentation/controllers/chat.controller';

/** Composition boundary: constructs enabled adapters and injects one registry.
 * @see docs/architecture/overview.md
 * @see test/chat.e2e-spec.ts
 */
@Module({
  imports: [ConfigModule],
  controllers: [ChatController],
  exports: [SendMessageUseCase],
  providers: [
    {
      provide: MODEL_REGISTRY,
      inject: [ConfigService],
      useFactory: (
        config: ConfigService<AppEnvironment>,
      ): ModelRegistryPort => {
        const entries: ConfiguredModel[] = [];
        if (config.get('GROQ_API_KEY', { infer: true })) {
          const adapter = new GroqAdapter({
            GROQ_API_KEY: config.getOrThrow('GROQ_API_KEY', { infer: true }),
            GROQ_MODEL: config.getOrThrow('GROQ_MODEL', { infer: true }),
            GROQ_TIMEOUT_MS: config.getOrThrow('GROQ_TIMEOUT_MS', {
              infer: true,
            }),
            GROQ_MAX_OUTPUT_TOKENS: config.getOrThrow(
              'GROQ_MAX_OUTPUT_TOKENS',
              {
                infer: true,
              },
            ),
          });
          entries.push({
            metadata: { id: 'groq-default', provider: 'groq', label: 'Groq' },
            generator: adapter,
            decisions: adapter,
            timeoutMs: config.getOrThrow('GROQ_TIMEOUT_MS', { infer: true }),
            maxOutputTokens: config.getOrThrow('GROQ_MAX_OUTPUT_TOKENS', {
              infer: true,
            }),
          });
        }
        if (config.get('GEMINI_API_KEY', { infer: true })) {
          const adapter = new GeminiAdapter({
            GEMINI_API_KEY: config.getOrThrow('GEMINI_API_KEY', {
              infer: true,
            }),
            GEMINI_MODEL: config.getOrThrow('GEMINI_MODEL', { infer: true }),
            GEMINI_TIMEOUT_MS: config.getOrThrow('GEMINI_TIMEOUT_MS', {
              infer: true,
            }),
            GEMINI_MAX_OUTPUT_TOKENS: config.getOrThrow(
              'GEMINI_MAX_OUTPUT_TOKENS',
              { infer: true },
            ),
          });
          entries.push({
            metadata: {
              id: 'gemini-default',
              provider: 'gemini',
              label: 'Gemini',
            },
            generator: adapter,
            decisions: adapter,
            timeoutMs: config.getOrThrow('GEMINI_TIMEOUT_MS', { infer: true }),
            maxOutputTokens: config.getOrThrow('GEMINI_MAX_OUTPUT_TOKENS', {
              infer: true,
            }),
          });
        }
        return new ConfiguredModelRegistry(entries);
      },
    },
    {
      provide: SendMessageUseCase,
      inject: [MODEL_REGISTRY, ConfigService],
      useFactory: (
        models: ModelRegistryPort,
        config: ConfigService<AppEnvironment>,
      ) =>
        new SendMessageUseCase(models, {
          turnTimeoutMs: config.getOrThrow('CHAT_TURN_TIMEOUT_MS', {
            infer: true,
          }),
          contextBudget: config.getOrThrow('CHAT_CONTEXT_BUDGET', {
            infer: true,
          }),
          decisionOutputTokens: config.getOrThrow(
            'CHAT_DECISION_MAX_OUTPUT_TOKENS',
            { infer: true },
          ),
          reviewOutputTokens: config.getOrThrow(
            'CHAT_REVIEW_MAX_OUTPUT_TOKENS',
            { infer: true },
          ),
        }),
    },
    {
      provide: ListModelsUseCase,
      inject: [MODEL_REGISTRY],
      useFactory: (models: ModelRegistryPort) => new ListModelsUseCase(models),
    },
  ],
})
export class ChatModule {}
