import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  BearerGuard,
  type AuthenticatedRequest,
} from '../../auth/presentation/bearer.guard';
import {
  CONVERSATIONS,
  type ConversationOperation,
  type ConversationStore,
} from '../application/conversation.port';
import { ConversationOperationPipe } from './conversation-operation.pipe';

/** One deliberate metadata operation per JSON request. Only the guard supplies identity. */
@Controller('conversation-operations')
@UseGuards(BearerGuard)
export class ConversationOperationsController {
  constructor(
    @Inject(CONVERSATIONS) private readonly store: ConversationStore,
  ) {}

  @Post()
  @HttpCode(200)
  apply(
    @Req() request: AuthenticatedRequest,
    @Body(ConversationOperationPipe) operation: ConversationOperation,
  ) {
    if (!request.is('application/json') || Object.keys(request.query).length)
      throw new BadRequestException();
    return this.store.applyOperation(request.principal, operation);
  }
}
