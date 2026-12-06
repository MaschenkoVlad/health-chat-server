// Runs before AppModule is imported, so .env and shell secrets are never needed.
process.env.PORT = '3000';
process.env.FRONTEND_ORIGIN = '';
process.env.GROQ_API_KEY = 'synthetic-e2e-key';
process.env.GROQ_MODEL = 'openai/gpt-oss-20b';
process.env.GROQ_TIMEOUT_MS = '20000';
process.env.GROQ_MAX_OUTPUT_TOKENS = '512';

// Chat tests replace the port; the bootstrap test only constructs the real SDK.
// Fail locally if accidental SDK traffic occurs in either case.
globalThis.fetch = jest.fn(() =>
  Promise.reject(new Error('External fetch is disabled in E2E tests.')),
);
