export interface AppEnvironment {
  PORT: number;
  FRONTEND_ORIGIN?: string;
}

export function validateEnvironment(
  environment: Record<string, unknown>,
): AppEnvironment {
  const rawPort = environment.PORT ?? '3000';
  if (typeof rawPort !== 'string' || !/^\d+$/.test(rawPort)) {
    throw new Error('PORT must be a decimal integer between 1 and 65535.');
  }

  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a decimal integer between 1 and 65535.');
  }

  const origin = environment.FRONTEND_ORIGIN;
  if (origin === undefined || origin === '') {
    return { PORT: port };
  }

  const originError =
    'FRONTEND_ORIGIN must be one exact HTTP(S) origin without credentials, path, query, fragment, or wildcard.';
  if (typeof origin !== 'string') {
    throw new Error(originError);
  }

  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error(originError);
  }

  // Comparing the serialized origin rejects paths, credentials and ambiguous forms.
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.origin !== origin ||
    url.hostname.includes('*')
  ) {
    throw new Error(originError);
  }

  return { PORT: port, FRONTEND_ORIGIN: origin };
}
