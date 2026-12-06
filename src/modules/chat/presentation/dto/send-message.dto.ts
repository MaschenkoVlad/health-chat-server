import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';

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
}
