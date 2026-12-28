import { Transform } from 'class-transformer';
import {
  IsInt,
  IsString,
  IsUUID,
  Max,
  Min,
  Validate,
  ValidateIf,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { MessageInputDto } from '../../chat/presentation/dto/send-message.dto';

@ValidatorConstraint({ name: 'titleUnits', async: false })
class TitleUnits implements ValidatorConstraintInterface {
  validate(value: unknown) {
    return (
      typeof value === 'string' &&
      value.length >= 1 &&
      value.length <= 100 &&
      !value.includes('\u0000')
    );
  }
}
/** Strict optional title; null and PostgreSQL-incompatible NUL are invalid. */
export class CreateConversationDto {
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Validate(TitleUnits)
  title?: string;
}
export class RenameConversationDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Validate(TitleUnits)
  title!: string;
  @IsInt()
  @Min(0)
  @Max(2147483646)
  expectedRevision!: number;
}
/** Shares message/model constraints with guest DTO without accepting client history. */
export class PrivateMessageDto extends MessageInputDto {
  @IsUUID() clientTurnId!: string;
  @IsInt()
  @Min(0)
  @Max(2147483646)
  expectedRevision!: number;
}
