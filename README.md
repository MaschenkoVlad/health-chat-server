# Health & Beauty AI Assistant — Backend

Phase 2A adds one stateless, non-streaming Groq chat request to the NestJS
foundation. `POST /api/chat/message` accepts one message and returns one answer;
`GET /api/health` remains a lightweight liveness check. The Vue frontend lives in
a separate repository and has not been changed.

**Local educational prototype only. Public deployment is not permitted yet.**
The server binds to `127.0.0.1`. Medical safety, topic enforcement and injection
resistance have not been evaluated. Before public exposure, implement abuse
prevention, request/concurrency quotas, privacy controls and evaluated safety.
CORS provides none of those protections.

## Prerequisites and versions

Use Node.js 22.15.0 or a newer 22.x release and npm 10.9.2 or a newer 10.x release.
Checks were run with Node.js 22.15.0 and npm 10.9.2.

| Component                                   | Installed version        |
| ------------------------------------------- | ------------------------ |
| NestJS common/core/platform-express/testing | 11.2.12                  |
| Nest CLI / schematics                       | 11.0.24 / 11.1.0         |
| `@nestjs/config`                            | 4.0.4                    |
| `openai` (Groq protocol client)             | 7.65.0                   |
| `class-validator` / `class-transformer`     | 0.15.1 / 0.5.1           |
| TypeScript                                  | 5.9.3                    |
| ESLint / typescript-eslint                  | 9.39.5 / 8.74.0          |
| Prettier                                    | 3.10.1                   |
| Jest / ts-jest / Supertest                  | 30.5.2 / 29.4.15 / 7.3.2 |

Direct dependencies are pinned in [package.json](package.json); npm's
[lockfile](package-lock.json) fixes the transitive graph. Existing tooling was
retained; see the [toolchain decision](docs/adr/001-foundation-toolchain.md).
No global Nest CLI is required. OpenAI SDK 7.65.0 requires Node >=22.

## Install, configure and run

```sh
npm ci
cp -n .env.example .env
```

Create a key in [Groq Console](https://console.groq.com/keys) and replace the
placeholder in your local `.env`. A Groq account and network access to Groq are
required for real generation. This backend uses **Groq inference** through the
`openai` npm SDK with a fixed Groq URL; it does not call the OpenAI inference
service. A ChatGPT subscription does not configure this Groq account or its quota.

The sole approved model is `openai/gpt-oss-20b`. Its `openai/` prefix identifies
the open-weight model, not the hosting provider. On 2026-11-27 it was verified in
the [Groq production catalog](https://console.groq.com/docs/models),
[model page](https://console.groq.com/docs/model/openai/gpt-oss-20b) and
[API reference](https://console.groq.com/docs/api-reference). The catalog now labels
the Llama models Enterprise, so older examples are not evidence of free access.

Check your organization's model permissions and
[Limits page](https://console.groq.com/settings/limits) before enabling requests.
For manual discovery, Groq documents authenticated `GET /openai/v1/models`; a
listing does not establish remaining quota. The app performs no discovery or
inference at startup. Changing models requires reviewing the server allowlist and
adapter parameters. No account access, quota or live model behavior was verified.

```sh
npm run start:dev
```

In another terminal, liveness performs no provider call:

```sh
curl -i http://127.0.0.1:3000/api/health
```

Expect HTTP 200 and `{"status":"ok"}`. After configuring Groq, this **optional,
manual command sends one real request and may consume quota or incur cost**:

```sh
curl -i http://127.0.0.1:3000/api/chat/message \
  -H 'Content-Type: application/json' \
  -d '{"message":"What is a moisturizer?"}'
```

A successful response is HTTP 200 with `{"answer":"..."}`; the actual text varies.
Examples and fixtures are synthetic. No live smoke test runs automatically.
An agent must obtain explicit authorization before running even one such request.

For a compiled **local** run, use `npm run build` then `npm run start:prod`.
The script name does not imply approval for public deployment. Stop with Ctrl+C.

## Environment configuration

| Variable                 | Default                            | Validation                                                            |
| ------------------------ | ---------------------------------- | --------------------------------------------------------------------- |
| `PORT`                   | `3000` when absent                 | Decimal integer 1..65535.                                             |
| `FRONTEND_ORIGIN`        | CORS disabled when absent or empty | One exact serialized HTTP(S) origin.                                  |
| `GROQ_API_KEY`           | Required                           | Nonempty string without whitespace. Never logged.                     |
| `GROQ_MODEL`             | Required                           | Exactly `openai/gpt-oss-20b`; no arbitrary IDs or URLs.               |
| `GROQ_TIMEOUT_MS`        | `20000`                            | Decimal integer 1000..60000 milliseconds.                             |
| `GROQ_MAX_OUTPUT_TOKENS` | `512`                              | Decimal integer 1..2048 completion tokens, including model reasoning. |

Numeric settings reject empty, signed, fractional, exponential and whitespace-padded
values. Invalid configuration fails before listening and names only the setting.
A syntactically valid key is not proof of valid credentials; startup never probes
Groq. The checked-in key is a placeholder and cannot generate real answers.

Origins must use canonical form: e.g. `http://localhost:5173`, without trailing
slash, path, credentials, query, fragment, wildcard or list. Explicit default
ports and uppercase hostnames are rejected. Scheme/host/port must match exactly.
Credentials remain disabled. Uncomment the example origin only if it matches the
actual local frontend. These existing CORS rules are unchanged.

`ConfigModule` reads `.env` from the working directory; process environment takes
precedence. Run from the repository root. Restart after changes. Real `.env`
files remain ignored; no local secrets are created by this implementation.
Required Groq settings now apply to the whole runtime, including startup for
health, although a health request itself never calls Groq.

## Checks

```sh
npm run typecheck
npm run lint
npm run format:check
npm run test:ci
npm run test:e2e -- --runInBand
npm run build
```

Unit tests use fake ports and a mocked SDK. E2E tests use the actual Nest pipeline,
override `TEXT_GENERATION_PORT`, set synthetic configuration before importing
`AppModule`, and block external fetches. No real key, `.env`, database or external
API is needed. A separate bootstrap test constructs the real adapter, calls only
health, and verifies zero external fetches. Bootstrap and E2E both call [configureApp](src/configure-app.ts).
Local socket/Watchman access can require sandbox permission.

`npm test`, `test:watch` and `test:cov` remain available. `npm run format` and
`npm run lint:fix` rewrite files; check commands do not. Agent instructions remain
excluded from formatting. The original `PORT=null` validator/test mismatch is
fixed: only an absent port receives a default.

The 2026-11-26 dependency audit recorded zero production vulnerabilities and 19
moderate development-tool findings in Nest CLI/Jest `glob`/`minimatch` chains.
The Phase 2A installation also reported 19 moderate findings. No forced toolchain
upgrade or transitive override was applied; this is not a fresh full audit result.

## Documentation and next steps

- [Chat API: exact input, output and error contracts](docs/api/chat.md)
- [Architecture, DI and port ownership](docs/architecture/overview.md)
- [LLM integration learning guide and DI exercise](docs/learning/llm-integration.md)
- [NestJS foundation](docs/learning/nestjs-foundation.md)
- [TypeScript configuration explained](docs/learning/typescript-configuration.md)
- [Health API](docs/api/health.md)
- [Agent instructions](AGENTS.md) and [documentation guidelines](docs/agent/documentation-guidelines.md)

No history, persistence, streaming, authentication, quota subsystem, classifier,
tools or RAG is implemented. Backend statelessness does not imply zero retention
by Groq. Prompts and SDK payloads are not logged; usage is not reported or estimated.
Timeouts do not prove that upstream generation stopped, and retries are disabled.

Separately scoped next tasks: connect the frontend to this REST contract, add a
bounded Gemini adapter with its own verification, then implement and evaluate
topic/safety guardrails and bounded dialogue context. None is started here.
