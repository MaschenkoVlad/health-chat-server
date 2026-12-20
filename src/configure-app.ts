import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import type { AppEnvironment } from './config/environment';
import { RequestErrorFilter } from './http/request-error.filter';
import { ChatValidationPipe } from './modules/chat/presentation/dto/chat-validation.pipe';

/**
 * Applies shared HTTP validation, safe request errors, prefix and optional CORS.
 * Used by both production bootstrap and HTTP tests; does not open a listener.
 * @see docs/api/chat.md
 */
export function configureApp(app: NestExpressApplication): void {
  // 26,000 allowed content units × 6 JSON escape bytes plus envelope headroom.
  // Register before Nest's default parser so valid escaped Unicode fits.
  app.useBodyParser('json', { limit: 192 * 1024 });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ChatValidationPipe());
  app.useGlobalFilters(new RequestErrorFilter());

  const config = app.get(ConfigService<AppEnvironment>);
  const origin = config.get('FRONTEND_ORIGIN', { infer: true });
  if (origin) {
    app.enableCors({ origin: [origin], credentials: false });
  }
}
