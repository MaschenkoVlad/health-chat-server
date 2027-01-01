import { randomBytes, createHash } from 'node:crypto';
import * as argon2 from 'argon2';
import type { CredentialsPort } from '../application/auth.ports';

/** Argon2id: 19 MiB, two passes, one lane (OWASP minimum); library generates salts. */
export class CredentialsAdapter implements CredentialsPort {
  private readonly dummy = this.hash(randomBytes(32).toString('hex'));
  hash(password: string): Promise<string> {
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  }
  async verify(hash: string | undefined, password: string): Promise<boolean> {
    return argon2.verify(hash ?? (await this.dummy), password);
  }
  refreshSecret(): string {
    return randomBytes(32).toString('base64url');
  }
  digest(secret: string): string {
    return createHash('sha256').update(secret).digest('hex');
  }
}
