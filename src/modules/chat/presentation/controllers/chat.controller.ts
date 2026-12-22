import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { negotiateResponse } from '../streaming/negotiate-response';
import { SseWriter } from '../streaming/sse-writer';
import {
  Body,
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { SendMessageUseCase } from '../../application/use-cases/send-message.use-case';
import { ListModelsUseCase } from '../../application/use-cases/list-models.use-case';
import {
  InvalidModelError,
  type ModelCatalog,
} from '../../application/ports/model-registry.port';
import {
  TextGenerationError,
  TurnCancelledError,
  type TextGenerationErrorCode,
} from '../../application/ports/text-generation.error';
import { SendMessageDto } from '../dto/send-message.dto';
import { ContextBudgetError } from '../../application/context/dialogue';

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
  async message(
    @Body() body: SendMessageDto,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const mode = negotiateResponse(request.get('accept'));
    response.vary('Accept');
    const controller = new AbortController();
    // Response close detects loss while provider work is pending. Request close may
    // mean normal body completion, so it is deliberately not used.
    const disconnected = () => {
      if (!response.writableFinished) controller.abort();
    };
    const failed = () => controller.abort();
    response.once('close', disconnected);
    response.once('error', failed);
    const writer = new SseWriter(response, controller.signal);
    try {
      if (response.destroyed) controller.abort();
      if (mode === 'sse') {
        const delivery = await this.sendMessage.executeStream(
          body.message,
          body.modelId,
          body.history,
          controller.signal,
        );
        await writer.deliver(delivery, randomUUID());
      } else {
        const reply = await this.sendMessage.execute(
          body.message,
          body.modelId,
          body.history,
          controller.signal,
        );
        if (
          !controller.signal.aborted &&
          !response.destroyed &&
          !response.writableEnded
        )
          response.status(200).json(reply);
      }
    } catch (error: unknown) {
      if (controller.signal.aborted || response.destroyed) return;
      if (error instanceof TurnCancelledError) {
        // An SDK-originated abort can occur before the peer closes. End this
        // cancelled transport too, rather than leaving an unanswered connection.
        response.destroy();
        return;
      }
      if (response.headersSent) {
        const failure =
          error instanceof TextGenerationError
            ? failures[error.code]
            : {
                code: 'STREAM_FAILURE',
                message: 'The response stream failed.',
              };
        writer.fail(failure.code, failure.message);
        return;
      }
      // A synchronous header/flush failure can leave pending SSE headers uncommitted.
      response.removeHeader('Content-Type');
      response.removeHeader('Cache-Control');
      response.removeHeader('X-Accel-Buffering');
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
    } finally {
      controller.abort();
      response.off('close', disconnected);
      response.off('error', failed);
    }
  }
}
