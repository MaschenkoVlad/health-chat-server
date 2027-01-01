import {
  BadRequestException,
  type PipeTransform,
  type Type,
} from '@nestjs/common';
import { ChatValidationPipe } from '../../chat/presentation/dto/chat-validation.pipe';
import type { ConversationOperation } from '../application/conversation.port';
import {
  CreateConversationOperationDto,
  DeleteConversationOperationDto,
  RenameConversationOperationDto,
} from './conversation-operation.dto';

const operationDtos = new Map<unknown, Type<ConversationOperation>>([
  ['create', CreateConversationOperationDto],
  ['rename', RenameConversationOperationDto],
  ['delete', DeleteConversationOperationDto],
]);

/** Supply the concrete DTO that Nest cannot infer from a TypeScript union. */
export class ConversationOperationPipe implements PipeTransform<
  unknown,
  Promise<ConversationOperation>
> {
  private readonly validation = new ChatValidationPipe();

  async transform(body: unknown): Promise<ConversationOperation> {
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !('kind' in body)
    )
      throw new BadRequestException();

    const metatype = operationDtos.get(body.kind);
    if (!metatype) throw new BadRequestException();

    // Nest and class-transformer can discard these keys before whitelist validation.
    if (
      Object.keys(body).some(
        (key) => key === 'prototype' || Object.hasOwn(Object.prototype, key),
      )
    )
      throw new BadRequestException();

    const operation = await this.validation.transform(body, {
      type: 'body',
      metatype,
    });
    if (!(operation instanceof metatype)) throw new BadRequestException();
    return operation;
  }
}
