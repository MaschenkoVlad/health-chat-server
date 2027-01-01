import {
  validateAccountsEnvironment,
  type AccountsEnvironment,
} from './accounts-environment';
import {
  DEFAULT_CHAT_POLICY,
  estimateCalls,
} from '../modules/chat/application/context/context-policy';

/** The only Groq model verified for text and strict structured decisions.
 * @see docs/learning/llm-integration.md
 */
export const APPROVED_GROQ_MODEL = 'openai/gpt-oss-20b';
/** Verified text model; account access must be checked separately.
 * @see docs/learning/multi-provider-llm.md
 */
export const APPROVED_GEMINI_MODEL = 'gemini-3.5-flash-lite';

/** Complete provider settings, available only after startup validation. */
export interface GroqConfiguration {
  GROQ_API_KEY: string;
  GROQ_MODEL: typeof APPROVED_GROQ_MODEL;
  GROQ_TIMEOUT_MS: number;
  GROQ_MAX_OUTPUT_TOKENS: number;
}

/** Gemini Developer API settings; never serialize credentials. */
export interface GeminiConfiguration {
  GEMINI_API_KEY: string;
  GEMINI_MODEL: typeof APPROVED_GEMINI_MODEL;
  GEMINI_TIMEOUT_MS: number;
  GEMINI_MAX_OUTPUT_TOKENS: number;
}

/** Validated startup settings. Never serialize this object: it contains a key.
 * @see README.md
 */
export interface AppEnvironment
  extends
    AccountsEnvironment,
    Partial<GroqConfiguration>,
    Partial<GeminiConfiguration> {
  PORT: number;
  FRONTEND_ORIGIN?: string;
  CHAT_TURN_TIMEOUT_MS: number;
  CHAT_CONTEXT_BUDGET: number;
  CHAT_DECISION_MAX_OUTPUT_TOKENS: number;
  CHAT_REVIEW_MAX_OUTPUT_TOKENS: number;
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

  const validated: AppEnvironment = {
    ...validateAccountsEnvironment(environment),
    PORT: port,
    CHAT_TURN_TIMEOUT_MS: boundedInteger(
      environment,
      'CHAT_TURN_TIMEOUT_MS',
      DEFAULT_CHAT_POLICY.turnTimeoutMs,
      1000,
      60000,
    ),
    CHAT_CONTEXT_BUDGET: boundedInteger(
      environment,
      'CHAT_CONTEXT_BUDGET',
      DEFAULT_CHAT_POLICY.contextBudget,
      8192,
      98304,
    ),
    CHAT_DECISION_MAX_OUTPUT_TOKENS: boundedInteger(
      environment,
      'CHAT_DECISION_MAX_OUTPUT_TOKENS',
      DEFAULT_CHAT_POLICY.decisionOutputTokens,
      1024,
      4096,
    ),
    CHAT_REVIEW_MAX_OUTPUT_TOKENS: boundedInteger(
      environment,
      'CHAT_REVIEW_MAX_OUTPUT_TOKENS',
      DEFAULT_CHAT_POLICY.reviewOutputTokens,
      1024,
      4096,
    ),
  };
  // A smaller per-request budget may still reject a large current message with 400.
  // The configured ceiling is below both approved model context/output limits.
  const fixedCosts = estimateCalls(
    '',
    [],
    {
      turnTimeoutMs: validated.CHAT_TURN_TIMEOUT_MS,
      contextBudget: validated.CHAT_CONTEXT_BUDGET,
      decisionOutputTokens: validated.CHAT_DECISION_MAX_OUTPUT_TOKENS,
      reviewOutputTokens: validated.CHAT_REVIEW_MAX_OUTPUT_TOKENS,
    },
    2048,
  );
  if (Math.max(...Object.values(fixedCosts)) >= validated.CHAT_CONTEXT_BUDGET) {
    throw new Error(
      'CHAT_CONTEXT_BUDGET must fit fixed prompts, schema and output-review reservations.',
    );
  }
  // Any setting opts a provider into validation, including an empty value.
  // To disable it, remove all four settings; partial configuration is an error.
  if (providerConfigured(environment, 'GROQ')) {
    validated.GROQ_API_KEY = providerKey(environment, 'GROQ_API_KEY');
    if (environment.GROQ_MODEL !== APPROVED_GROQ_MODEL) {
      throw new Error(`GROQ_MODEL must be ${APPROVED_GROQ_MODEL}.`);
    }
    validated.GROQ_MODEL = APPROVED_GROQ_MODEL;
    validated.GROQ_TIMEOUT_MS = boundedInteger(
      environment,
      'GROQ_TIMEOUT_MS',
      20000,
      1000,
      60000,
    );
    validated.GROQ_MAX_OUTPUT_TOKENS = boundedInteger(
      environment,
      'GROQ_MAX_OUTPUT_TOKENS',
      512,
      1,
      2048,
    );
  }
  if (providerConfigured(environment, 'GEMINI')) {
    validated.GEMINI_API_KEY = providerKey(environment, 'GEMINI_API_KEY');
    if (environment.GEMINI_MODEL !== APPROVED_GEMINI_MODEL) {
      throw new Error(`GEMINI_MODEL must be ${APPROVED_GEMINI_MODEL}.`);
    }
    validated.GEMINI_MODEL = APPROVED_GEMINI_MODEL;
    validated.GEMINI_TIMEOUT_MS = boundedInteger(
      environment,
      'GEMINI_TIMEOUT_MS',
      20000,
      1000,
      60000,
    );
    validated.GEMINI_MAX_OUTPUT_TOKENS = boundedInteger(
      environment,
      'GEMINI_MAX_OUTPUT_TOKENS',
      512,
      1,
      2048,
    );
  }
  if (!validated.GROQ_API_KEY && !validated.GEMINI_API_KEY) {
    throw new Error(
      'Configure at least one provider: GROQ_API_KEY and GROQ_MODEL, or GEMINI_API_KEY and GEMINI_MODEL.',
    );
  }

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

function providerConfigured(
  environment: Record<string, unknown>,
  prefix: string,
): boolean {
  return ['API_KEY', 'MODEL', 'TIMEOUT_MS', 'MAX_OUTPUT_TOKENS'].some(
    (suffix) => environment[`${prefix}_${suffix}`] !== undefined,
  );
}

function providerKey(
  environment: Record<string, unknown>,
  key: string,
): string {
  const value = environment[key];
  if (typeof value !== 'string' || !value || /\s/.test(value)) {
    throw new Error(`${key} is required and must not contain whitespace.`);
  }
  return value;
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
