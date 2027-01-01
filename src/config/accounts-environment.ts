/** Validated database/session settings. Never log this object. */
export interface AccountsEnvironment {
  DATABASE_URL: string;
  AUTH_JWT_SECRET: string;
  AUTH_COOKIE_SECURE: boolean;
}

/** Require independent 256-bit signing material and explicit local HTTP exception. */
export function validateAccountsEnvironment(
  values: Record<string, unknown>,
): AccountsEnvironment {
  const url = values.DATABASE_URL;
  try {
    if (typeof url !== 'string') throw new Error();
    const parsed = new URL(url);
    if (
      !['postgresql:', 'postgres:'].includes(parsed.protocol) ||
      !parsed.hostname ||
      parsed.pathname.length < 2
    )
      throw new Error();
  } catch {
    throw new Error('DATABASE_URL must identify a PostgreSQL database.');
  }
  const secret = values.AUTH_JWT_SECRET;
  if (typeof secret !== 'string' || !/^[a-fA-F0-9]{64}$/.test(secret)) {
    throw new Error(
      'AUTH_JWT_SECRET must contain 32 independently generated random bytes encoded as 64 hex characters.',
    );
  }
  const secure = values.AUTH_COOKIE_SECURE ?? 'true';
  if (secure !== 'true' && secure !== 'false')
    throw new Error('AUTH_COOKIE_SECURE must be true or false.');
  if (
    secure === 'false' &&
    !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(
      String(values.FRONTEND_ORIGIN),
    )
  ) {
    throw new Error(
      'AUTH_COOKIE_SECURE=false requires a loopback HTTP FRONTEND_ORIGIN.',
    );
  }
  return {
    DATABASE_URL: url,
    AUTH_JWT_SECRET: secret,
    AUTH_COOKIE_SECURE: secure === 'true',
  };
}
