import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { Response } from 'express';
import {
  BearerGuard,
  type AuthenticatedRequest,
} from '../../auth/presentation/bearer.guard';
import { deliverChat } from '../../chat/presentation/streaming/deliver-chat';
import {
  CONVERSATIONS,
  type ConversationStore,
  type ConversationCursor,
} from '../application/conversation.port';
import { SendPrivateMessageUseCase } from '../application/send-private-message.use-case';
import {
  CreateConversationDto,
  RenameConversationDto,
  PrivateMessageDto,
} from './conversation.dto';

/** Bearer-owned resources; malformed identifiers/markers are rejected before database access. */
@Controller('conversations')
@UseGuards(BearerGuard)
export class ConversationsController {
  constructor(
    @Inject(CONVERSATIONS) private readonly store: ConversationStore,
    private readonly send: SendPrivateMessageUseCase,
  ) {}
  @Post()
  create(
    @Req() request: AuthenticatedRequest,
    @Body() body: CreateConversationDto,
  ) {
    return this.store.create(
      request.principal,
      body.title ?? 'New conversation',
    );
  }
  @Get()
  async list(
    @Req() request: AuthenticatedRequest,
    @Query() query: Record<string, unknown>,
  ) {
    if (Object.keys(query).some((key) => key !== 'cursor'))
      throw new BadRequestException();
    const page = await this.store.list(
      request.principal.userId,
      parseCursor(query.cursor),
    );
    return {
      ...page,
      nextCursor: page.nextCursor
        ? Buffer.from(JSON.stringify(page.nextCursor)).toString('base64url')
        : null,
    };
  }
  @Get(':id')
  load(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: Record<string, unknown>,
  ) {
    if (Object.keys(query).some((key) => key !== 'before'))
      throw new BadRequestException();
    const value = query.before;
    if (
      value !== undefined &&
      (typeof value !== 'string' ||
        !/^[1-9]\d{0,9}$/.test(value) ||
        Number(value) > 2147483647)
    )
      throw new BadRequestException();
    return this.store.load(
      request.principal.userId,
      id,
      value === undefined ? undefined : Number(value),
    );
  }
  @Patch(':id')
  rename(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: RenameConversationDto,
  ) {
    return this.store.rename(
      request.principal,
      id,
      body.title,
      body.expectedRevision,
    );
  }
  @Delete(':id')
  @HttpCode(204)
  delete(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.store.delete(request.principal, id);
  }
  @Post(':id/messages')
  @HttpCode(200)
  message(
    @Req() request: AuthenticatedRequest,
    @Res() response: Response,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: PrivateMessageDto,
  ) {
    return deliverChat(request, response, (streaming, signal) =>
      this.send.execute(request.principal, id, body, streaming, signal),
    );
  }
}

/** Cursor values only influence an owner-scoped bounded query; they never grant access. */
function parseCursor(raw: unknown): ConversationCursor | undefined {
  if (raw === undefined) return undefined;
  try {
    if (
      typeof raw !== 'string' ||
      raw.length > 256 ||
      !/^[A-Za-z0-9_-]+$/.test(raw)
    )
      throw new Error();
    const parsed: unknown = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    );
    if (
      typeof parsed !== 'object' ||
      !parsed ||
      Array.isArray(parsed) ||
      Object.keys(parsed).length !== 2 ||
      !('id' in parsed) ||
      typeof parsed.id !== 'string' ||
      !isUUID(parsed.id) ||
      !('updatedAt' in parsed) ||
      typeof parsed.updatedAt !== 'string' ||
      new Date(parsed.updatedAt).toISOString() !== parsed.updatedAt
    )
      throw new Error();
    return { id: parsed.id, updatedAt: parsed.updatedAt };
  } catch {
    throw new BadRequestException();
  }
}
