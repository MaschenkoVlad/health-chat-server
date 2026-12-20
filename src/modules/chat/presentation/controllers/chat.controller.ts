import {
  Body,
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { SendMessageUseCase } from '../../application/use-cases/send-message.use-case';
import { ListModelsUseCase } from '../../application/use-cases/list-models.use-case';
import {
  InvalidModelError,
  type ModelCatalog,
} from '../../application/ports/model-registry.port';
import {
  TextGenerationError,
  type TextGenerationErrorCode,
} from '../../application/ports/text-generation.error';
import { SendMessageDto } from '../dto/send-message.dto';
import { ContextBudgetError } from '../../application/context/dialogue';
import type { ChatReply } from '../../application/guardrails/decisions';

const failures: Record<
  TextGenerationErrorCode,
  { statusCode: number; code: string; message: string }
> = {
  rate_limit: {
    statusCode: 429,
    code: 'PROVIDER_RATE_LIMITED',
    message: 'The provider rate or quota limit was reached.',
  },
  timeout: {
    statusCode: 504,
    code: 'PROVIDER_TIMEOUT',
    message: 'The provider request timed out.',
  },
  unavailable: {
    statusCode: 503,
    code: 'PROVIDER_UNAVAILABLE',
    message: 'The provider is temporarily unavailable.',
  },
  invalid_response: {
    statusCode: 502,
    code: 'PROVIDER_INVALID_RESPONSE',
    message: 'The provider returned an invalid or incomplete answer.',
  },
  upstream_failure: {
    statusCode: 502,
    code: 'PROVIDER_FAILURE',
    message: 'The provider request failed.',
  },
};

/** Inbound HTTP adapter: maps validated input and sanitized application failures.
 * @see docs/api/chat.md
 */
@Controller('chat')
export class ChatController {
  constructor(
    private readonly sendMessage: SendMessageUseCase,
    private readonly listModels: ListModelsUseCase,
  ) {}

  /** Safe configured metadata only; never probes provider readiness or quota. */
  @Get('models')
  models(): ModelCatalog {
    return this.listModels.execute();
  }

  @Post('message')
  @HttpCode(HttpStatus.OK)
  async message(@Body() body: SendMessageDto): Promise<ChatReply> {
    try {
      return await this.sendMessage.execute(
        body.message,
        body.modelId,
        body.history,
      );
    } catch (error: unknown) {
      if (error instanceof InvalidModelError) throw new BadRequestException();
      if (error instanceof ContextBudgetError) {
        throw new HttpException(
          {
            statusCode: 400,
            code: 'CONTEXT_BUDGET_EXCEEDED',
            message:
              'The current message cannot fit the configured context budget.',
          },
          400,
        );
      }
      if (error instanceof TextGenerationError) {
        const failure = failures[error.code];
        throw new HttpException(failure, failure.statusCode);
      }
      // Unexpected failures also must not reach Nest's default raw error logger.
      throw new HttpException(
        {
          statusCode: 500,
          code: 'INTERNAL_ERROR',
          message: 'An internal error occurred.',
        },
        500,
      );
    }
  }
}
