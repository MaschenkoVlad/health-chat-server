import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { AppEnvironment } from '../../config/environment';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { AuthService } from './application/auth.service';
import {
  ACCESS_TOKENS,
  CREDENTIALS,
  IDENTITY_STORE,
  type AccessTokensPort,
  type CredentialsPort,
  type IdentityStore,
} from './application/auth.ports';
import { AccessTokensAdapter } from './infrastructure/access-tokens.adapter';
import { CredentialsAdapter } from './infrastructure/credentials.adapter';
import { PrismaIdentityStore } from './infrastructure/prisma-identity.store';
import { AuthController } from './presentation/auth.controller';
import { BearerGuard } from './presentation/bearer.guard';
import { BrowserAuthGuard } from './presentation/browser-auth.guard';

/** Wires application-owned identity/credential/token ports; exports only private-route authentication. */
@Module({
  imports: [ConfigModule, DatabaseModule],
  controllers: [AuthController],
  providers: [
    BearerGuard,
    BrowserAuthGuard,
    { provide: IDENTITY_STORE, useClass: PrismaIdentityStore },
    { provide: CREDENTIALS, useClass: CredentialsAdapter },
    {
      provide: ACCESS_TOKENS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<AppEnvironment>) =>
        new AccessTokensAdapter(
          config.getOrThrow('AUTH_JWT_SECRET', { infer: true }),
        ),
    },
    {
      provide: AuthService,
      inject: [IDENTITY_STORE, CREDENTIALS, ACCESS_TOKENS],
      useFactory: (
        store: IdentityStore,
        credentials: CredentialsPort,
        tokens: AccessTokensPort,
      ) => new AuthService(store, credentials, tokens),
    },
  ],
  exports: [BearerGuard, AuthService],
})
export class AuthModule {}
