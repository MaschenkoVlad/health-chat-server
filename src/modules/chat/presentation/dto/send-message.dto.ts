import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsString,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { CHAT_LIMITS } from '../../application/context/dialogue';

/** UTF-16 bounds and NUL-free text shared by guest and persisted dialogue.
 * class-validator Length counts code points; this contract requires UTF-16 units.
 */
@ValidatorConstraint({ name: 'utf16Text', async: false })
class Utf16Text implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    const owner: unknown = args.object;
    const max =
      args.property === 'message'
        ? CHAT_LIMITS.message
        : typeof owner === 'object' &&
            owner !== null &&
            'role' in owner &&
            owner.role === 'assistant'
          ? CHAT_LIMITS.answer
          : CHAT_LIMITS.message;
    return (
      typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= max &&
      !value.includes('\u0000')
    );
  }
}

/** Prior assistant text is as untrusted as prior user text. Preserve content exactly. */
export class HistoryEntryDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @Validate(Utf16Text)
  content!: string;
}

/** Aggregate constraints complement nested per-entry DTO validation. */
@ValidatorConstraint({ name: 'completeHistoryPairs', async: false })
class CompleteHistoryPairs implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (!Array.isArray(value) || value.length % 2 !== 0) return false;
    let total = 0;
    for (let index = 0; index < value.length; index++) {
      const entry: unknown = value[index];
      if (
        typeof entry !== 'object' ||
        entry === null ||
        !('role' in entry) ||
        entry.role !== (index % 2 === 0 ? 'user' : 'assistant') ||
        !('content' in entry) ||
        typeof entry.content !== 'string'
      )
        return false;
      total += entry.content.length;
    }
    return total <= CHAT_LIMITS.historyContent;
  }
}

/** Strict Phase 4 request body; only omission allows defaults, never null.
 * @see docs/api/chat.md
 */
export class MessageInputDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Validate(Utf16Text)
  message!: string;

  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  modelId?: string;
}

/** Guest-only context supplied by the browser. */
export class SendMessageDto extends MessageInputDto {
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(CHAT_LIMITS.historyEntries)
  @ValidateNested({ each: true })
  @Type(() => HistoryEntryDto)
  @Validate(CompleteHistoryPairs)
  history?: HistoryEntryDto[];
}
