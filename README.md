# Health & Beauty AI Assistant — Backend

Phase 1 implements a small NestJS application with validated startup configuration
and one liveness endpoint. The Vue 3/TypeScript frontend lives in a separate
repository. Chat and AI behavior are not implemented yet.

## Prerequisites and versions

Use Node.js 22.15.0 or a newer 22.x release, and npm 10.9.2 or a newer 10.x release.
Initialization was verified with Node.js 22.15.0 and npm 10.9.2.

| Component                                   | Installed version        |
| ------------------------------------------- | ------------------------ |
| NestJS common/core/platform-express/testing | 11.2.12                  |
| Nest CLI / schematics                       | 11.0.24 / 11.1.0         |
| `@nestjs/config`                            | 4.0.4                    |
| TypeScript                                  | 5.9.3                    |
| ESLint / typescript-eslint                  | 9.39.5 / 8.74.0          |
| Prettier                                    | 3.10.1                   |
| Jest / ts-jest / Supertest                  | 30.5.2 / 29.4.15 / 7.3.2 |

Direct dependencies are pinned in [package.json](package.json); npm's
[lockfile](package-lock.json) fixes the transitive dependency graph. Nest CLI 11
provided the standard TypeScript, ESLint, Prettier and Jest foundation. See the
[toolchain decision](docs/adr/001-foundation-toolchain.md) for compatibility details.
No globally installed Nest CLI is required.

## Install and run

From the repository root:

```sh
npm ci
npm run start:dev
```

The server defaults to port 3000. In another terminal:

```sh
curl -i http://localhost:3000/api/health
```

Expect HTTP 200, JSON content type and `{"status":"ok"}`. See the canonical
[health API contract](docs/api/health.md) for CORS, errors and limitations.

For a compiled local run:

```sh
npm run build
npm run start:prod
```

Stop the process with Ctrl+C. `npm run start` compiles and runs once;
`npm run start:dev` rebuilds on source changes.

## Environment configuration

A `.env` file is optional. To customize settings, copy the safe example if you do
not already have a local file:

```sh
cp -n .env.example .env
```

| Variable          | Default                            | Validation and behavior                                                                                                                            |
| ----------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`            | `3000` when absent                 | Decimal digits representing an integer from 1 to 65535; empty, signed, fractional, exponential and whitespace-padded values fail startup.          |
| `FRONTEND_ORIGIN` | CORS disabled when absent or empty | One exact serialized HTTP(S) origin, for example `http://localhost:5173`. No trailing slash, path, credentials, query, fragment, wildcard or list. |

Origins must use their canonical URL form: lowercase scheme/hostname and no
explicit default port (`http://localhost`, not `http://localhost:80`). A different
scheme, host or non-default port is a different origin. Credentials are disabled.
For local Vue development, uncomment `FRONTEND_ORIGIN=http://localhost:5173` in
`.env` if that is the frontend's actual origin.

`ConfigModule` reads `.env` from the working directory; existing process
environment variables take precedence. Run commands from the repository root.
[Validation](src/config/environment.ts) runs before listening. Invalid values
produce an error naming the setting, without echoing its value. An occupied port
also prevents startup. Restart after changing configuration.

Real `.env` files are ignored by Git; `.env.example` remains eligible for tracking.
No API keys, database configuration or external services are needed in this phase.

## Checks

```sh
npm run typecheck
npm run lint
npm run format:check
npm run test:ci
npm run test:e2e -- --runInBand
npm run build
```

`npm test` runs the unit suite; `npm run test:watch` reruns it on changes and
`npm run test:cov` collects coverage. `npm run test:ci` is a deterministic single
process unit-test command, not a CI pipeline. E2E tests use local HTTP sockets;
restricted sandboxes may require permission to bind a local port. No tests call
external APIs.

Use `npm run format` or `npm run lint:fix` to apply formatting/lint fixes. The
check commands do not rewrite source files. Existing agent instruction files are
excluded from formatting so that their contents remain intact.

Tests cover environment boundaries in
[environment.spec.ts](src/config/environment.spec.ts) and real Nest HTTP routing,
the `/api` prefix and CORS in [health.e2e-spec.ts](test/health.e2e-spec.ts).
The HTTP suite overrides configuration lookups for its two CORS scenarios after
loading the real `AppModule`; any local startup configuration must still be valid.
Both bootstrap and E2E tests call [configureApp](src/configure-app.ts).

Dependency audit on 2026-11-26: `npm audit --omit=dev` reported zero vulnerabilities.
The full `npm audit` reported 19 moderate findings in development-tool dependency
chains (`glob`/`minimatch` under Nest CLI and Jest). npm proposes major toolchain
changes for complete remediation; no forced upgrades or transitive overrides
were applied. Installation also reports deprecations for ESLint 9, `glob` 10 and
`node-abort-controller`. These are known tooling limitations, not passing checks.

## Documentation and next step

- [Architecture and module responsibilities](docs/architecture/overview.md)
- [NestJS foundation learning guide](docs/learning/nestjs-foundation.md)
- [Health API contract](docs/api/health.md)
- [Toolchain decision](docs/adr/001-foundation-toolchain.md)
- [Agent instructions](AGENTS.md) and [documentation guidelines](docs/agent/documentation-guidelines.md)

Liveness only proves that this process can answer a lightweight HTTP request.
There is no readiness endpoint, persistence, authentication, LLM integration or
medical safety implementation. The next separately scoped task is one
non-streaming LLM integration with an application-owned port and one provider.
