import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { AccessTokensAdapter } from './access-tokens.adapter';
import { CredentialsAdapter } from './credentials.adapter';

const secret = 'ab'.repeat(32);
const adapter = new AccessTokensAdapter(secret);
const principal = { userId: randomUUID(), sessionId: randomUUID() };
it('issues and verifies fixed-purpose, bounded access tokens', () => {
  const token = adapter.issue(principal);
  expect(adapter.verify(token)).toEqual(principal);
  expect(jwt.decode(token, { complete: true })?.header.alg).toBe('HS256');
});
it.each([
  { purpose: 'refresh' },
  { aud: 'another-app' },
  { iss: 'another-issuer' },
  { sid: 'invalid' },
  { sub: 'invalid' },
  { exp: 1 },
  { iat: Math.floor(Date.now() / 1000) + 300 },
])('rejects invalid claims %j', (override) => {
  const token = jwt.sign(
    {
      purpose: 'access',
      sid: principal.sessionId,
      sub: principal.userId,
      aud: 'health-beauty-browser',
      iss: 'health-beauty-api',
      exp: Math.floor(Date.now() / 1000) + 900,
      ...override,
    },
    Buffer.from(secret, 'hex'),
    { algorithm: 'HS256' },
  );
  expect(() => adapter.verify(token)).toThrow('UNAUTHENTICATED');
});
it('rejects a token signed with a different key', () => {
  expect(() =>
    adapter.verify(new AccessTokensAdapter('cd'.repeat(32)).issue(principal)),
  ).toThrow('UNAUTHENTICATED');
});
it('uses salted Argon2id and preserves spaces/Unicode; unknown users still do verification work', async () => {
  const credentials = new CredentialsAdapter();
  const password = ' 😀 Synthetic password  ';
  const hash = await credentials.hash(password);
  expect(hash).toContain('$argon2id$v=19$m=19456,t=2,p=1$');
  expect(await credentials.hash(password)).not.toBe(hash);
  expect(await credentials.verify(hash, password)).toBe(true);
  expect(await credentials.verify(hash, password.trim())).toBe(false);
  expect(await credentials.verify(undefined, password)).toBe(false);
  const refresh = credentials.refreshSecret();
  expect(refresh).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(credentials.digest(refresh)).toMatch(/^[a-f0-9]{64}$/);
});
