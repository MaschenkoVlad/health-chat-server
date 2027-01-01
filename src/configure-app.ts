import type { Request, Response, NextFunction } from 'express';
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
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (
      /^\/api\/(auth|conversations|conversation-operations)(\/|$)/i.test(
        req.path,
      )
    )
      res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useBodyParser('json', { limit: 192 * 1024 });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ChatValidationPipe());
  app.useGlobalFilters(new RequestErrorFilter());

  const config = app.get(ConfigService<AppEnvironment>);
  const origin = config.get('FRONTEND_ORIGIN', { infer: true });
  if (origin) {
    app.enableCors({
      origin: (requested, done) =>
        done(null, requested === origin ? origin : false),
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Requested-With',
        'Accept',
      ],
    });
  }
}
