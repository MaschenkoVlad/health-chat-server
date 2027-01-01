import { AccountError } from '../modules/auth/application/account.error';
import {
  ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

/** Sanitizes parser/DTO/unknown failures, preserving explicitly mapped HTTP errors.
 * @see docs/api/chat.md
 */
@Catch()
export class RequestErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.destroyed || response.writableEnded) return;
    if (exception instanceof AccountError) {
      const errors = {
        UNAUTHENTICATED: [401, 'Invalid credentials or session.'],
        REGISTRATION_CONFLICT: [409, 'Registration could not be completed.'],
        NOT_FOUND: [404, 'Conversation not found.'],
        REVISION_CONFLICT: [409, 'The conversation revision has changed.'],
        OPERATION_ID_REUSED: [
          409,
          'Operation ID already used for another request.',
        ],
        CONFLICT: [
          409,
          'The conversation changed or this turn was already submitted.',
        ],
        INVALID_REQUEST: [400, 'Invalid request.'],
      } as const;
      const [statusCode, message] = errors[exception.code];
      response
        .status(statusCode)
        .json({ statusCode, code: exception.code, message });
      return;
    }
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
    const mapped =
      exception instanceof HttpException ? exception.getResponse() : undefined;
    if (
      statusCode === 400 &&
      typeof mapped === 'object' &&
      mapped !== null &&
      'code' in mapped &&
      mapped.code === 'CONTEXT_BUDGET_EXCEEDED'
    ) {
      response.status(400).json(mapped);
      return;
    }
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
          : host.switchToHttp().getRequest<Request>().path !==
              '/api/chat/message'
            ? 'Invalid request.'
            : 'Body must contain a nonblank message of at most 2000 UTF-16 code units, optionally an enabled modelId and at most four complete user/assistant history pairs. No other fields are allowed.',
    });
  }
}
