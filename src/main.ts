import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import type { AppEnvironment } from './config/environment';
import { configureApp } from './configure-app';
import type { NestExpressApplication } from '@nestjs/platform-express';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);
  app.enableShutdownHooks();
  const config = app.get(ConfigService<AppEnvironment>);
  await app.listen(config.getOrThrow('PORT', { infer: true }), '127.0.0.1');
}
void bootstrap();
