import { spawnSync } from 'node:child_process';

// Explicit opt-in: never read DATABASE_URL/.env to decide which database to test.
const raw = process.env.TEST_DATABASE_URL;
let valid = false;
try {
  const url = new URL(raw);
  valid =
    ['postgres:', 'postgresql:'].includes(url.protocol) &&
    ['localhost', '127.0.0.1'].includes(url.hostname) &&
    url.pathname.endsWith('_test') &&
    !url.search &&
    !url.hash;
} catch {
  /* Print only a safe setting name below. */
}
if (!valid) {
  console.error(
    'TEST_DATABASE_URL must explicitly identify a disposable loopback PostgreSQL database ending in _test, without URL parameters.',
  );
  process.exit(1);
}
const env = {
  ...process.env,
  DATABASE_URL: raw,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --experimental-vm-modules`,
};
for (const args of [
  ['prisma', 'generate'],
  ['prisma', 'migrate', 'deploy'],
  ['prisma', 'migrate', 'status'],
  [
    'jest',
    '--config',
    'test/jest-e2e.json',
    '--runInBand',
    '--watchman=false',
    'phase6.database.e2e-spec.ts',
    'phase8d.database.e2e-spec.ts',
  ],
]) {
  const result = spawnSync(`node_modules/.bin/${args[0]}`, args.slice(1), {
    env,
    stdio: 'inherit',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
