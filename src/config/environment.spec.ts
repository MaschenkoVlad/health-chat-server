import { validateEnvironment } from './environment';

describe('validateEnvironment', () => {
  it('uses port 3000 and disables CORS when optional settings are absent', () => {
    expect(validateEnvironment({})).toEqual({ PORT: 3000 });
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
    expect(validateEnvironment({ FRONTEND_ORIGIN: '' })).toEqual({
      PORT: 3000,
    });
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
});
