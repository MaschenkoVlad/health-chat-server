import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppEnvironment } from './config/environment';
import { RequestErrorFilter } from './http/request-error.filter';
import { ChatValidationPipe } from './modules/chat/presentation/dto/chat-validation.pipe';

/**
 * Applies shared HTTP validation, safe request errors, prefix and optional CORS.
 * Used by both production bootstrap and HTTP tests; does not open a listener.
 * @see docs/api/chat.md
 */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ChatValidationPipe());
  app.useGlobalFilters(new RequestErrorFilter());

  const config = app.get(ConfigService<AppEnvironment>);
  const origin = config.get('FRONTEND_ORIGIN', { infer: true });
  if (origin) {
    app.enableCors({ origin: [origin], credentials: false });
  }
}
