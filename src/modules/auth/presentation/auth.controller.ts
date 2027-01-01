import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response, CookieOptions } from 'express';
import type { AppEnvironment } from '../../../config/environment';
import { AuthService } from '../application/auth.service';
import { AccountError } from '../application/account.error';
import { BearerGuard, type AuthenticatedRequest } from './bearer.guard';
import { BrowserAuthGuard } from './browser-auth.guard';
import { CredentialsDto, EmptyAuthDto } from './auth.dto';

/** Cookie transport only; raw refresh credentials never enter public response bodies. */
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService<AppEnvironment>,
  ) {}
  @Post('register')
  @UseGuards(BrowserAuthGuard)
  async register(
    @Body() body: CredentialsDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.deliver(
      await this.auth.register(body.email, body.password),
      response,
    );
  }
  @Post('login')
  @HttpCode(200)
  @UseGuards(BrowserAuthGuard)
  async login(
    @Body() body: CredentialsDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.deliver(
      await this.auth.login(body.email, body.password),
      response,
    );
  }
  @Post('refresh')
  @HttpCode(200)
  @UseGuards(BrowserAuthGuard)
  async refresh(
    @Body() _body: EmptyAuthDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    try {
      return this.deliver(
        await this.auth.refresh(this.secret(request)),
        response,
      );
    } catch (error) {
      if (error instanceof AccountError && error.code === 'UNAUTHENTICATED')
        response.clearCookie('hb_refresh', this.options());
      throw error;
    }
  }
  @Post('logout')
  @HttpCode(204)
  @UseGuards(BrowserAuthGuard)
  async logout(
    @Body() _body: EmptyAuthDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.logout(this.secret(request));
    response.clearCookie('hb_refresh', this.options());
  }
  @Get('me')
  @UseGuards(BearerGuard)
  me(@Req() request: AuthenticatedRequest) {
    return this.auth.me(request.principal);
  }

  private secret(request: Request): string | undefined {
    const matches = (request.get('cookie') ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.startsWith('hb_refresh='));
    const value = matches.length === 1 ? matches[0].slice(11) : '';
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
  }
  private options(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.config.getOrThrow('AUTH_COOKIE_SECURE', { infer: true }),
      sameSite: 'lax',
      path: '/api/auth',
    };
  }
  private deliver(
    result: Awaited<ReturnType<AuthService['login']>>,
    response: Response,
  ) {
    response.cookie('hb_refresh', result.refreshSecret, {
      ...this.options(),
      expires: result.expiresAt,
    });
    return result.body;
  }
}
