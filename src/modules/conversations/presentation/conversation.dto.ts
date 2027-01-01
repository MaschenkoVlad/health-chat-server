import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsInt, IsString, IsUUID, Max, Min, ValidateIf } from 'class-validator';
import { MessageInputDto } from '../../chat/presentation/dto/send-message.dto';

/** Leave space for the next revision in a PostgreSQL integer. */
const MAX_EXPECTED_REVISION = 2147483646;

/** Return null for invalid titles so optional DTOs distinguish them from omitted fields. */
function normalizedTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.trim();
  return title.length >= 1 && title.length <= 100 && !title.includes('\u0000')
    ? title
    : null;
}

/** Apply the same trimmed UTF-16 title rules to ordinary and replayable writes. */
export function ConversationTitle() {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => normalizedTitle(value)),
    IsString(),
  );
}

/** Require an integer revision without coercing strings from the request. */
export function ExpectedRevision() {
  return applyDecorators(IsInt(), Min(0), Max(MAX_EXPECTED_REVISION));
}

/** Strict optional title; null and PostgreSQL-incompatible NUL are invalid. */
export class CreateConversationDto {
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @ConversationTitle()
  title?: string;
}
export class RenameConversationDto {
  @ConversationTitle()
  title!: string;
  @ExpectedRevision()
  expectedRevision!: number;
}
/** Shares message/model constraints with guest DTO without accepting client history. */
export class PrivateMessageDto extends MessageInputDto {
  @IsUUID() clientTurnId!: string;
  @ExpectedRevision()
  expectedRevision!: number;
}
