import { AuthModule } from './modules/auth/auth.module';
import { ConversationsModule } from './modules/conversations/conversations.module';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from './config/environment';
import { HealthModule } from './modules/health/health.module';
import { ChatModule } from './modules/chat/chat.module';

/** Composition root: validates configuration and wires health, chat, accounts and saved conversations.
 * @see docs/architecture/overview.md
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      validate: validateEnvironment,
      skipProcessEnv: true,
    }),
    AuthModule,
    ConversationsModule,
    HealthModule,
    ChatModule,
  ],
})
export class AppModule {}
