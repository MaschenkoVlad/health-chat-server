import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnvironment } from './config/environment';

/**
 * Applies the shared HTTP prefix and optional CORS policy before initialization.
 * Used by both production bootstrap and HTTP tests; does not open a listener.
 * @see docs/api/health.md
 */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api');

  const config = app.get(ConfigService<AppEnvironment>); // ???
  const origin = config.get('FRONTEND_ORIGIN', { infer: true }); // ???
  if (origin) {
    app.enableCors({ origin: [origin], credentials: false }); // ???
  }
}
