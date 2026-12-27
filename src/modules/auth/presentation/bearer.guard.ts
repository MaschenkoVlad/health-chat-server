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

/** Bearer only: verify fixed token claims AND the current database session on every request. */
@Injectable()
export class BearerGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.get('authorization');
    if (!header || header.length > 4096 || !/^Bearer \S+$/.test(header))
      throw new AccountError('UNAUTHENTICATED');
    request.principal = await this.auth.authenticate(header.slice(7));
    return true;
  }
}
