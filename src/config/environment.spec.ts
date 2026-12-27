import {
  APPROVED_GROQ_MODEL,
  APPROVED_GEMINI_MODEL,
  validateEnvironment as validateRaw,
} from './environment';

const accountSettings = {
  DATABASE_URL: 'postgresql://synthetic@127.0.0.1:5434/health_chat_test',
  AUTH_JWT_SECRET: 'ab'.repeat(32),
};
const validate = (values: Record<string, unknown>) =>
  validateRaw({ ...accountSettings, ...values });
const fakeGroq = {
  GROQ_API_KEY: 'synthetic-test-key',
  GROQ_MODEL: APPROVED_GROQ_MODEL,
};
const fakeGemini = {
  GEMINI_API_KEY: 'synthetic-gemini-key',
  GEMINI_MODEL: APPROVED_GEMINI_MODEL,
};
const validateEnvironment = (values: Record<string, unknown>) =>
  validate({ ...fakeGroq, ...values });

describe('validateEnvironment', () => {
  it('requires at least one provider and supports Gemini-only or both', () => {
    expect(() => validate({})).toThrow('Configure at least one provider');
    expect(validate(fakeGemini)).toEqual({
      ...accountSettings,
      AUTH_COOKIE_SECURE: true,
      PORT: 3000,
      CHAT_TURN_TIMEOUT_MS: 60000,
      CHAT_CONTEXT_BUDGET: 65536,
      CHAT_DECISION_MAX_OUTPUT_TOKENS: 2048,
      CHAT_REVIEW_MAX_OUTPUT_TOKENS: 2048,
      ...fakeGemini,
      GEMINI_TIMEOUT_MS: 20000,
      GEMINI_MAX_OUTPUT_TOKENS: 512,
    });
    expect(validate({ ...fakeGemini, ...fakeGroq })).toMatchObject({
      ...fakeGemini,
      ...fakeGroq,
    });
  });

  it.each([
    'GEMINI_API_KEY',
    'GEMINI_MODEL',
    'GEMINI_TIMEOUT_MS',
    'GEMINI_MAX_OUTPUT_TOKENS',
  ])('fails for partial Gemini configuration: %s', (key) => {
    expect(() => validate({ ...fakeGroq, [key]: 'synthetic' })).toThrow(
      /GEMINI_(API_KEY|MODEL)/,
    );
  });

  it.each([undefined, null, '', ' ', 'key with spaces', 123])(
    'rejects invalid Gemini key %p without disclosing it',
    (GEMINI_API_KEY) => {
      expect(() => validate({ ...fakeGemini, GEMINI_API_KEY })).toThrow(
        'GEMINI_API_KEY is required and must not contain whitespace.',
      );
    },
  );

  it.each([
    undefined,
    null,
    '',
    APPROVED_GROQ_MODEL,
    'https://example.invalid',
    ' gemini-3.5-flash-lite',
  ])('rejects an unapproved Gemini model %p', (GEMINI_MODEL) => {
    expect(() => validate({ ...fakeGemini, GEMINI_MODEL })).toThrow(
      `GEMINI_MODEL must be ${APPROVED_GEMINI_MODEL}.`,
    );
  });

  describe.each([
    { key: 'GEMINI_TIMEOUT_MS', min: 1000, max: 60000 },
    { key: 'GEMINI_MAX_OUTPUT_TOKENS', min: 1, max: 2048 },
  ] as const)('$key bounds', ({ key, min, max }) => {
    it.each([min, max])('accepts boundary %i', (value) => {
      expect(validate({ ...fakeGemini, [key]: String(value) })[key]).toBe(
        value,
      );
    });
    it.each(['', ' ', '0', '-1', '1.5', '1e3', ' 1000 ', null, 1000])(
      'rejects malformed value %p',
      (value) => {
        expect(() => validate({ ...fakeGemini, [key]: value })).toThrow(key);
      },
    );
    it('rejects out-of-range values', () => {
      for (const value of [min - 1, max + 1])
        expect(() => validate({ ...fakeGemini, [key]: String(value) })).toThrow(
          key,
        );
    });
  });
  it('uses port 3000 and disables CORS when optional settings are absent', () => {
    expect(validateEnvironment({})).toEqual({
      ...accountSettings,
      AUTH_COOKIE_SECURE: true,
      PORT: 3000,
      CHAT_TURN_TIMEOUT_MS: 60000,
      CHAT_CONTEXT_BUDGET: 65536,
      CHAT_DECISION_MAX_OUTPUT_TOKENS: 2048,
      CHAT_REVIEW_MAX_OUTPUT_TOKENS: 2048,
      ...fakeGroq,
      GROQ_TIMEOUT_MS: 20000,
      GROQ_MAX_OUTPUT_TOKENS: 512,
    });
  });

  it.each(['1', '3000', '65535'])('accepts port %s as a number', (PORT) => {
    expect(validateEnvironment({ PORT }).PORT).toBe(Number(PORT));
  });

  it.each([
    '',
    ' ',
    '0',
    '-1',
    '65536',
    '1.5',
    '3e3',
    '0xBB8',
    '3000abc',
    ' 3000 ',
    null,
    3000,
  ])('rejects invalid port %p', (PORT) => {
    expect(() => validateEnvironment({ PORT })).toThrow(
      'PORT must be a decimal integer between 1 and 65535.',
    );
  });

  it('treats an empty frontend origin as disabled', () => {
    expect(
      validateEnvironment({ FRONTEND_ORIGIN: '' }).FRONTEND_ORIGIN,
    ).toBeUndefined();
  });

  it.each([
    'http://localhost:5173',
    'https://frontend.example',
    'http://127.0.0.1:5173',
    'http://[::1]:5173',
  ])('accepts exact origin %s', (FRONTEND_ORIGIN) => {
    expect(validateEnvironment({ FRONTEND_ORIGIN }).FRONTEND_ORIGIN).toBe(
      FRONTEND_ORIGIN,
    );
  });

  it.each([
    '*',
    'null',
    'localhost:5173',
    'ftp://frontend.example',
    'http://localhost:5173/',
    'http://localhost:5173/app',
    'http://localhost:5173?query=1',
    'http://localhost:5173#fragment',
    'http://user:password@localhost:5173',
    'https://*.example.com',
    'http://localhost:5173,http://localhost:5174',
    ' http://localhost:5173',
    'http://localhost:80',
    ' ',
    null,
    5173,
  ])('rejects invalid frontend origin %p', (FRONTEND_ORIGIN) => {
    expect(() => validateEnvironment({ FRONTEND_ORIGIN })).toThrow(
      /^FRONTEND_ORIGIN must be one exact HTTP\(S\) origin/,
    );
  });

  it.each([undefined, null, '', ' ', ' padded ', 'key\nvalue', 123])(
    'rejects missing/invalid key %p without echoing it',
    (GROQ_API_KEY) => {
      expect(() => validateEnvironment({ GROQ_API_KEY })).toThrow(
        'GROQ_API_KEY is required and must not contain whitespace.',
      );
    },
  );

  it.each([
    undefined,
    null,
    '',
    'unverified-model',
    'https://example.invalid',
    ' openai/gpt-oss-20b',
  ])('rejects unapproved model %p', (GROQ_MODEL) => {
    expect(() => validateEnvironment({ GROQ_MODEL })).toThrow(
      `GROQ_MODEL must be ${APPROVED_GROQ_MODEL}.`,
    );
  });

  describe.each([
    { key: 'GROQ_TIMEOUT_MS', min: 1000, max: 60000 },
    { key: 'GROQ_MAX_OUTPUT_TOKENS', min: 1, max: 2048 },
  ] as const)('$key bounds', ({ key, min, max }) => {
    it.each([min, max])('accepts boundary %i', (value) => {
      expect(validateEnvironment({ [key]: String(value) })[key]).toBe(value);
    });
    it.each(['', ' ', '0', '-1', '1.5', '1e3', ' 1000 ', null, 1000])(
      'rejects malformed value %p',
      (value) => {
        expect(() => validateEnvironment({ [key]: value })).toThrow(key);
      },
    );
    it('rejects values outside the range', () => {
      for (const value of [min - 1, max + 1]) {
        expect(() => validateEnvironment({ [key]: String(value) })).toThrow(
          key,
        );
      }
    });
  });
});

describe('Phase 4 policy budgets', () => {
  it.each([
    'CHAT_TURN_TIMEOUT_MS',
    'CHAT_CONTEXT_BUDGET',
    'CHAT_DECISION_MAX_OUTPUT_TOKENS',
    'CHAT_REVIEW_MAX_OUTPUT_TOKENS',
  ])('rejects malformed %s', (key) => {
    for (const value of [
      '',
      '0',
      '-1',
      '1.1',
      '1e3',
      ' 2000 ',
      null,
      2048,
      '999999',
    ])
      expect(() => validate({ ...fakeGroq, [key]: value })).toThrow(key);
  });
  it('rejects an in-range budget unable to fit fixed review reservations', () => {
    expect(() =>
      validate({ ...fakeGroq, CHAT_CONTEXT_BUDGET: '8192' }),
    ).toThrow('fixed prompts');
  });
  it('accepts bounded lower deadlines and maximum structured reservations', () => {
    expect(
      validate({
        ...fakeGroq,
        CHAT_TURN_TIMEOUT_MS: '1000',
        CHAT_CONTEXT_BUDGET: '98304',
        CHAT_DECISION_MAX_OUTPUT_TOKENS: '4096',
        CHAT_REVIEW_MAX_OUTPUT_TOKENS: '4096',
      }),
    ).toMatchObject({
      CHAT_TURN_TIMEOUT_MS: 1000,
      CHAT_CONTEXT_BUDGET: 98304,
      CHAT_DECISION_MAX_OUTPUT_TOKENS: 4096,
      CHAT_REVIEW_MAX_OUTPUT_TOKENS: 4096,
    });
  });
});
