export const IDENTITY_STORE = Symbol('IDENTITY_STORE');
export const CREDENTIALS = Symbol('CREDENTIALS');
export const ACCESS_TOKENS = Symbol('ACCESS_TOKENS');

/** Public identity; never contains password hashes or session records. */
export interface UserIdentity {
  id: string;
  email: string;
}
/** Verified identity passed by the bearer guard, never read from a client body. */
export interface Principal {
  userId: string;
  sessionId: string;
}
export interface SessionIdentity {
  user: UserIdentity;
  sessionId: string;
  expiresAt: Date;
}

/** Atomic identity/session operations. Rotation returns null AFTER committing replay revocation. */
export interface IdentityStore {
  register(
    email: string,
    passwordHash: string,
    digest: string,
    expiresAt: Date,
  ): Promise<SessionIdentity>;
  findLogin(
    email: string,
  ): Promise<(UserIdentity & { passwordHash: string }) | null>;
  openSession(
    userId: string,
    digest: string,
    expiresAt: Date,
  ): Promise<SessionIdentity>;
  active(principal: Principal): Promise<UserIdentity | null>;
  rotate(digest: string, replacement: string): Promise<SessionIdentity | null>;
  logout(digest: string): Promise<void>;
}

/** Maintained password/opaque-secret primitives, implemented outside application logic. */
export interface CredentialsPort {
  hash(password: string): Promise<string>;
  verify(hash: string | undefined, password: string): Promise<boolean>;
  refreshSecret(): string;
  digest(secret: string): string;
}

/** Fixed-purpose signed access tokens; parsing/signature validation belongs to the adapter. */
export interface AccessTokensPort {
  readonly lifetimeSeconds: number;
  issue(principal: Principal): string;
  verify(token: string): Principal;
}
