import {
  Injectable,
  ForbiddenException,
  UnsupportedMediaTypeException,
  HttpException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { AppEnvironment } from '../../../config/environment';

/** Exact origin/header gates plus bounded per-process IP throttling. Proxy trust is disabled. */
@Injectable()
export class BrowserAuthGuard implements CanActivate {
  private readonly windows = new Map<
    string,
    { count: number; until: number }
  >();
  constructor(private readonly config: ConfigService<AppEnvironment>) {}
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const origin = this.config.get('FRONTEND_ORIGIN', { infer: true });
    if (
      !origin ||
      request.get('origin') !== origin ||
      request.get('x-requested-with') !== 'HealthBeautyAI'
    )
      throw new ForbiddenException({
        statusCode: 403,
        code: 'CSRF_REJECTED',
        message: 'Browser origin or request header rejected.',
      });
    if (!request.is('application/json'))
      throw new UnsupportedMediaTypeException({
        statusCode: 415,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Content-Type must be application/json.',
      });
    const now = Date.now();
    for (const [key, entry] of this.windows)
      if (entry.until <= now) this.windows.delete(key);
    const key = request.ip ?? 'unknown';
    const entry = this.windows.get(key) ?? { count: 0, until: now + 60000 };
    if (
      entry.count >= 20 ||
      (!this.windows.has(key) && this.windows.size >= 10000)
    )
      throw new HttpException(
        {
          statusCode: 429,
          code: 'AUTH_RATE_LIMITED',
          message: 'Too many requests. Try again later.',
        },
        429,
      );
    entry.count++;
    this.windows.set(key, entry);
    return true;
  }
}
