import { validateAccountsEnvironment } from './accounts-environment';

const valid = {
  DATABASE_URL: 'postgresql://synthetic@127.0.0.1/health_chat_test',
  AUTH_JWT_SECRET: 'ab'.repeat(32),
};
it('defaults to Secure cookies and rejects missing/invalid independent signing configuration', () => {
  expect(validateAccountsEnvironment(valid).AUTH_COOKIE_SECURE).toBe(true);
  expect(() =>
    validateAccountsEnvironment({ ...valid, AUTH_JWT_SECRET: undefined }),
  ).toThrow('AUTH_JWT_SECRET');
  expect(() =>
    validateAccountsEnvironment({
      ...valid,
      AUTH_JWT_SECRET: 'synthetic-secret',
    }),
  ).toThrow('AUTH_JWT_SECRET');
});
it.each([undefined, '', 'https://example.test/db', 'postgresql://localhost'])(
  'rejects invalid DATABASE_URL without echoing it',
  (DATABASE_URL) => {
    expect(() =>
      validateAccountsEnvironment({ ...valid, DATABASE_URL }),
    ).toThrow('DATABASE_URL must identify a PostgreSQL database.');
  },
);
it.each(['https://example.test', 'http://example.test', undefined])(
  'rejects non-local insecure cookies at %s',
  (FRONTEND_ORIGIN) => {
    expect(() =>
      validateAccountsEnvironment({
        ...valid,
        FRONTEND_ORIGIN,
        AUTH_COOKIE_SECURE: 'false',
      }),
    ).toThrow('loopback HTTP');
  },
);
it('requires an explicit local HTTP exception', () => {
  expect(
    validateAccountsEnvironment({
      ...valid,
      FRONTEND_ORIGIN: 'http://localhost:5173',
      AUTH_COOKIE_SECURE: 'false',
    }).AUTH_COOKIE_SECURE,
  ).toBe(false);
});
