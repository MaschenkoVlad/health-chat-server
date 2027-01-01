import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsString,
  MaxLength,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

@ValidatorConstraint({ name: 'passwordCodePoints', async: false })
class PasswordCodePoints implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      typeof value === 'string' &&
      [...value].length >= 15 &&
      [...value].length <= 128
    );
  }
}
/** Canonicalize email only. Password whitespace and Unicode are preserved exactly. */
export class CredentialsDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsString()
  @Validate(PasswordCodePoints)
  password!: string;
}
/** Strict empty JSON object for cookie-authenticated refresh/logout. */
export class EmptyAuthDto {}
