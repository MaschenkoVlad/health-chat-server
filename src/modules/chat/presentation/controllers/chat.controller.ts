import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { SendMessageUseCase } from '../../application/use-cases/send-message.use-case';
import {
  TextGenerationError,
  type TextGenerationErrorCode,
} from '../../application/ports/text-generation.error';
import { SendMessageDto } from '../dto/send-message.dto';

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
  constructor(private readonly sendMessage: SendMessageUseCase) {}

  @Post('message')
  @HttpCode(HttpStatus.OK)
  async message(@Body() body: SendMessageDto): Promise<{ answer: string }> {
    try {
      return await this.sendMessage.execute(body.message);
    } catch (error: unknown) {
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
