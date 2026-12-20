import {
  type ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import { SendMessageDto } from './send-message.dto';

/** Validates the original chat body before Nest strips prototype-related keys.
 * @remarks Ordinary DTO constraints still run through class-validator. The raw
 * shape check makes rejection of every extra field consistent, including keys
 * that class-transformer deliberately skips for prototype-pollution protection.
 * @see docs/api/chat.md
 */
export class ChatValidationPipe extends ValidationPipe {
  constructor() {
    super({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
      validationError: { target: false, value: false },
      exceptionFactory: () => new BadRequestException(),
    });
  }

  override async transform(
    value: unknown,
    metadata: ArgumentMetadata,
  ): Promise<unknown> {
    if (
      metadata.metatype === SendMessageDto &&
      (typeof value !== 'object' ||
        value === null ||
        Array.isArray(value) ||
        Object.keys(value).some(
          (key) => !['message', 'modelId', 'history'].includes(key),
        ) ||
        !Object.hasOwn(value, 'message'))
    ) {
      throw new BadRequestException();
    }
    if (
      metadata.metatype === SendMessageDto &&
      typeof value === 'object' &&
      value !== null &&
      'history' in value &&
      Array.isArray(value.history)
    ) {
      for (const entry of value.history as unknown[]) {
        if (
          typeof entry !== 'object' ||
          entry === null ||
          Array.isArray(entry) ||
          Object.keys(entry).some(
            (key) => !['role', 'content'].includes(key),
          ) ||
          !Object.hasOwn(entry, 'role') ||
          !Object.hasOwn(entry, 'content')
        ) {
          throw new BadRequestException();
        }
      }
    }
    const validated: unknown = await super.transform(value, metadata);
    return validated;
  }
}
