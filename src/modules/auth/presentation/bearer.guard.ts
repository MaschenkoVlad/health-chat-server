import {
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../application/auth.service';
import type { Principal } from '../application/auth.ports';
import { AccountError } from '../application/account.error';

export interface AuthenticatedRequest extends Request {
  principal: Principal;
}

/** Accepts case-insensitive Bearer schemes; preserves the token for claim/session verification. */
@Injectable()
export class BearerGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.get('authorization');
    if (!header || header.length > 4096 || !/^Bearer \S+$/i.test(header))
      throw new AccountError('UNAUTHENTICATED');
    request.principal = await this.auth.authenticate(header.slice(7));
    return true;
  }
}
