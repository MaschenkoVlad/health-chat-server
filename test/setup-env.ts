// Runs before AppModule is imported, so .env and shell secrets are never needed.
process.env.PORT = '3000';
process.env.FRONTEND_ORIGIN = '';
process.env.GROQ_API_KEY = 'synthetic-e2e-key';
process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
process.env.GROQ_TIMEOUT_MS = '20000';
process.env.GROQ_MAX_OUTPUT_TOKENS = '512';

process.env.GEMINI_API_KEY = 'synthetic-gemini-e2e-key';
process.env.GEMINI_MODEL = 'gemini-3.5-flash-lite';
process.env.GEMINI_TIMEOUT_MS = '20000';
process.env.GEMINI_MAX_OUTPUT_TOKENS = '512';

// Chat tests replace the registry; the bootstrap test only constructs the real SDK.
// Fail locally if accidental SDK traffic occurs in either case.
globalThis.fetch = jest.fn(() =>
  Promise.reject(new Error('External fetch is disabled in E2E tests.')),
);

process.env.CHAT_TURN_TIMEOUT_MS = '60000';
process.env.CHAT_CONTEXT_BUDGET = '65536';
process.env.CHAT_DECISION_MAX_OUTPUT_TOKENS = '2048';
process.env.CHAT_REVIEW_MAX_OUTPUT_TOKENS = '2048';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://synthetic@127.0.0.1:5434/health_chat_test';
process.env.AUTH_JWT_SECRET = 'ab'.repeat(32);
process.env.AUTH_COOKIE_SECURE = 'true';
