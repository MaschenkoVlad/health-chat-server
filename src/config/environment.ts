/** The only model verified for this phase; changes require adapter review.
 * @see docs/learning/llm-integration.md
 */
export const APPROVED_GROQ_MODEL = 'openai/gpt-oss-20b';

/** Validated startup settings. Never serialize this object: it contains a key.
 * @see README.md
 */
export interface AppEnvironment {
  PORT: number;
  FRONTEND_ORIGIN?: string;
  GROQ_API_KEY: string;
  GROQ_MODEL: typeof APPROVED_GROQ_MODEL;
  GROQ_TIMEOUT_MS: number;
  GROQ_MAX_OUTPUT_TOKENS: number;
}

/** Validates configuration before listening, without contacting any provider.
 * @throws Error naming an invalid setting without disclosing its value.
 * @see README.md
 */
export function validateEnvironment(
  environment: Record<string, unknown>,
): AppEnvironment {
  const rawPort = environment.PORT === undefined ? '3000' : environment.PORT;
  if (typeof rawPort !== 'string' || !/^\d+$/.test(rawPort)) {
    throw new Error('PORT must be a decimal integer between 1 and 65535.');
  }

  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be a decimal integer between 1 and 65535.');
  }

  const apiKey = environment.GROQ_API_KEY;
  if (typeof apiKey !== 'string' || !apiKey || /\s/.test(apiKey)) {
    throw new Error(
      'GROQ_API_KEY is required and must not contain whitespace.',
    );
  }
  if (environment.GROQ_MODEL !== APPROVED_GROQ_MODEL) {
    throw new Error(`GROQ_MODEL must be ${APPROVED_GROQ_MODEL}.`);
  }

  const validated: AppEnvironment = {
    PORT: port,
    GROQ_API_KEY: apiKey,
    GROQ_MODEL: APPROVED_GROQ_MODEL,
    GROQ_TIMEOUT_MS: boundedInteger(
      environment,
      'GROQ_TIMEOUT_MS',
      20000,
      1000,
      60000,
    ),
    GROQ_MAX_OUTPUT_TOKENS: boundedInteger(
      environment,
      'GROQ_MAX_OUTPUT_TOKENS',
      512,
      1,
      2048,
    ),
  };

  const origin = environment.FRONTEND_ORIGIN;
  if (origin === undefined || origin === '') {
    return validated;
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

  return { ...validated, FRONTEND_ORIGIN: origin };
}

function boundedInteger(
  environment: Record<string, unknown>,
  key: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  const raw =
    environment[key] === undefined ? String(defaultValue) : environment[key];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new Error(
      `${key} must be a decimal integer between ${min} and ${max}.`,
    );
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `${key} must be a decimal integer between ${min} and ${max}.`,
    );
  }
  return value;
}
