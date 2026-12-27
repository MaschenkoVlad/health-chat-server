import jwt from 'jsonwebtoken';
import { isUUID } from 'class-validator';
import type { AccessTokensPort, Principal } from '../application/auth.ports';
import { AccountError } from '../application/account.error';

const AUDIENCE = 'health-beauty-browser';
const ISSUER = 'health-beauty-api';
const ALGORITHM = 'HS256';

/** Fixed HS256/issuer/audience/purpose; no algorithm or key selection from client input. */
export class AccessTokensAdapter implements AccessTokensPort {
  readonly lifetimeSeconds = 900;
  private readonly key: Buffer;
  constructor(secret: string) {
    this.key = Buffer.from(secret, 'hex');
  }
  issue(principal: Principal): string {
    return jwt.sign({ sid: principal.sessionId, purpose: 'access' }, this.key, {
      algorithm: ALGORITHM,
      issuer: ISSUER,
      audience: AUDIENCE,
      subject: principal.userId,
      expiresIn: this.lifetimeSeconds,
    });
  }
  verify(token: string): Principal {
    try {
      const claims = jwt.verify(token, this.key, {
        algorithms: [ALGORITHM],
        issuer: ISSUER,
        audience: AUDIENCE,
        maxAge: this.lifetimeSeconds,
      });
      if (
        typeof claims === 'string' ||
        claims.purpose !== 'access' ||
        typeof claims.sub !== 'string' ||
        !isUUID(claims.sub) ||
        typeof claims.sid !== 'string' ||
        !isUUID(claims.sid) ||
        typeof claims.iat !== 'number' ||
        claims.iat > Date.now() / 1000 ||
        typeof claims.exp !== 'number' ||
        claims.exp - claims.iat > this.lifetimeSeconds
      )
        throw new Error();
      return { userId: claims.sub, sessionId: claims.sid };
    } catch {
      throw new AccountError('UNAUTHENTICATED');
    }
  }
}
