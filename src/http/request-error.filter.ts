import {
  ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Response } from 'express';

/** Sanitizes parser/DTO/unknown failures, preserving explicitly mapped HTTP errors.
 * @see docs/api/chat.md
 */
@Catch()
export class RequestErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    // Express body-parser's 413 is not a Nest HttpException. Handle its known
    // shape explicitly so the default exception logger cannot dump parser data.
    const parserTooLarge =
      exception instanceof Error &&
      'type' in exception &&
      exception.type === 'entity.too.large';
    const statusCode =
      exception instanceof HttpException
        ? exception.getStatus()
        : parserTooLarge
          ? 413
          : 500;
    const response = host.switchToHttp().getResponse<Response>();
    if (statusCode !== 400 && statusCode !== 413) {
      response.status(statusCode).json(
        exception instanceof HttpException
          ? exception.getResponse()
          : {
              statusCode: 500,
              code: 'INTERNAL_ERROR',
              message: 'An internal error occurred.',
            },
      );
      return;
    }
    response.status(statusCode).json({
      statusCode,
      code: statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_REQUEST',
      message:
        statusCode === 413
          ? 'The request body is too large.'
          : 'Body must contain message: a string of 1 to 2000 characters after trimming, and optionally modelId: an enabled catalog ID. No other fields are allowed.',
    });
  }
}
