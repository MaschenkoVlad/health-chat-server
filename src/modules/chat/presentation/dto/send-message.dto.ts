import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Length, ValidateIf } from 'class-validator';

/** The complete inbound body. The shared ValidationPipe rejects extra fields.
 * @see docs/api/chat.md
 */
export class SendMessageDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(1, 2000)
  message!: string;

  // IsOptional would also skip null. Only omission may use the server default.
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  modelId?: string;
}
