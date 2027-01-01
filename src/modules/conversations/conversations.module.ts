import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { AuthModule } from '../auth/auth.module';
import { ChatModule } from '../chat/chat.module';
import { SendMessageUseCase } from '../chat/application/use-cases/send-message.use-case';
import {
  CONVERSATIONS,
  type ConversationStore,
} from './application/conversation.port';
import { SendPrivateMessageUseCase } from './application/send-private-message.use-case';
import { PrismaConversationStore } from './infrastructure/prisma-conversation.store';
import { ConversationsController } from './presentation/conversations.controller';
import { ConversationOperationsController } from './presentation/conversation-operations.controller';

/** Adds persistence around the existing policy pipeline without making guest chat depend on storage. */
@Module({
  imports: [DatabaseModule, AuthModule, ChatModule],
  controllers: [ConversationsController, ConversationOperationsController],
  providers: [
    { provide: CONVERSATIONS, useClass: PrismaConversationStore },
    {
      provide: SendPrivateMessageUseCase,
      inject: [CONVERSATIONS, SendMessageUseCase],
      useFactory: (store: ConversationStore, generation: SendMessageUseCase) =>
        new SendPrivateMessageUseCase(store, generation),
    },
  ],
})
export class ConversationsModule {}
