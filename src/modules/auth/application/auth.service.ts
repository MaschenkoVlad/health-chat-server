import { AccountError } from './account.error';
import type {
  AccessTokensPort,
  CredentialsPort,
  IdentityStore,
  Principal,
  SessionIdentity,
} from './auth.ports';

/** First-party session orchestration; HTTP cookies and JWT implementation stay at the edges. */
export class AuthService {
  constructor(
    private readonly store: IdentityStore,
    private readonly credentials: CredentialsPort,
    private readonly tokens: AccessTokensPort,
  ) {}

  async register(email: string, password: string) {
    const secret = this.credentials.refreshSecret();
    const session = await this.store.register(
      email,
      await this.credentials.hash(password),
      this.credentials.digest(secret),
      this.expiry(),
    );
    return this.delivery(session, secret);
  }

  async login(email: string, password: string) {
    const user = await this.store.findLogin(email);
    const valid = await this.credentials.verify(user?.passwordHash, password);
    if (!user || !valid) throw new AccountError('UNAUTHENTICATED');
    const secret = this.credentials.refreshSecret();
    return this.delivery(
      await this.store.openSession(
        user.id,
        this.credentials.digest(secret),
        this.expiry(),
      ),
      secret,
    );
  }

  async refresh(secret: string | undefined) {
    if (!secret) throw new AccountError('UNAUTHENTICATED');
    const replacement = this.credentials.refreshSecret();
    const session = await this.store.rotate(
      this.credentials.digest(secret),
      this.credentials.digest(replacement),
    );
    if (!session) throw new AccountError('UNAUTHENTICATED');
    return this.delivery(session, replacement);
  }

  async logout(secret: string | undefined): Promise<void> {
    if (secret) await this.store.logout(this.credentials.digest(secret));
  }

  async authenticate(token: string): Promise<Principal> {
    const principal = this.tokens.verify(token);
    await this.me(principal);
    return principal;
  }

  async me(principal: Principal) {
    const user = await this.store.active(principal);
    if (!user) throw new AccountError('UNAUTHENTICATED');
    return { user };
  }

  private expiry() {
    return new Date(Date.now() + 7 * 86400_000);
  }
  private delivery(session: SessionIdentity, refreshSecret: string) {
    return {
      body: {
        user: session.user,
        accessToken: this.tokens.issue({
          userId: session.user.id,
          sessionId: session.sessionId,
        }),
        expiresIn: this.tokens.lifetimeSeconds,
      },
      refreshSecret,
      expiresAt: session.expiresAt,
    };
  }
}
