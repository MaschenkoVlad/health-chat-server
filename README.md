# Health & Beauty AI Assistant — Backend

Phase 6 adds PostgreSQL persistence, email/password sessions and owner-scoped
conversations around the existing reviewed JSON/SSE generation pipeline. Phase 8D
adds optional [replay-safe metadata operations](docs/api/conversations.md#replay-safe-metadata-operations)
for manual sync. Guest chat stays stateless. The separate Vue repository is unchanged. Use the canonical
[auth](docs/api/auth.md), [conversation](docs/api/conversations.md) and
[streaming](docs/api/chat-streaming.md) contracts for the frontend handoff.

**Local educational prototype only. Public deployment is not permitted yet.**
The app binds to `127.0.0.1`. Guardrails are probabilistic; use synthetic data only.
The client outbox, automatic sending, a change feed, tools, agent loops and RAG
remain outside this phase.

## Prerequisites and versions

Use Node.js 22.15.0 or a newer 22.x release and npm 10.9.2 or a newer 10.x release.
Phase 8D validation used Node 26.13.1/npm 11.20.0 available in this workspace.
The declared Node 22/npm 10 toolchain was not rerun in this phase. Direct versions are pinned in
[package.json](package.json), with the npm [lockfile](package-lock.json).

| Component                                   | Installed version        |
| ------------------------------------------- | ------------------------ |
| NestJS common/core/platform-express/testing | 11.2.12                  |
| Nest CLI / schematics                       | 11.0.24 / 11.1.0         |
| `@nestjs/config`                            | 4.0.4                    |
| `openai` (Groq compatibility client)        | 7.65.0                   |
| `@google/genai` (Gemini Developer API)      | 3.7.0                    |
| `class-validator` / `class-transformer`     | 0.15.1 / 0.5.1           |
| TypeScript                                  | 5.9.3                    |
| ESLint / typescript-eslint                  | 9.39.5 / 8.74.0          |
| Prettier                                    | 3.10.1                   |
| Jest / ts-jest / Supertest                  | 30.5.2 / 29.4.15 / 7.3.2 |

Only the official Gemini SDK was added in Phase 3. Both SDKs require Node >=22.
No legacy Google SDK, paid OpenAI inference integration or unrelated upgrade was
added. See the [toolchain ADR](docs/adr/001-foundation-toolchain.md).

## Install, configure and run

```sh
npm ci
npm run db:generate
cp -n .env.example .env
```

First configure independent `AUTH_JWT_SECRET`, `POSTGRES_PASSWORD` and matching
`DATABASE_URL`, then `docker compose up -d db` and `npm run db:migrate` against your
identified new development database. Follow the [database setup and recovery guide](docs/learning/accounts-persistence.md).
For the existing local browser proxy use `FRONTEND_ORIGIN=http://localhost:5173`
and the explicit loopback-only `AUTH_COOKIE_SECURE=false` exception.

Configure one or both providers locally. Keep credentials exclusively on the
backend and never commit `.env`. The template keeps the existing Groq settings
and leaves Gemini commented out. For Gemini-only operation, remove all four
`GROQ_*` settings and enable the Gemini block. Do not enable billing as part of
this exercise; verify your account's free-tier access before sending requests.

- Groq: create a key in [Groq Console](https://console.groq.com/keys), select
  `GROQ_MODEL=openai/gpt-oss-20b`, and check model permissions and
  [account limits](https://console.groq.com/settings/limits). The `openai/` model
  prefix identifies weights, while inference runs on Groq's fixed URL.
- Gemini: obtain a key in [AI Studio](https://aistudio.google.com/api-keys), select
  `GEMINI_MODEL=gemini-3.5-flash-lite`, and inspect your
  [active rate limits](https://aistudio.google.com/rate-limit). This uses the
  Gemini Developer API, not Vertex AI.

These are the only approved vendor IDs. Text/structured/streaming APIs were checked against official documentation and
installed SDKs on **2026-12-20**; see [SDK mapping](docs/learning/llm-streaming.md). Public listings do not prove
account access, available quota or free-tier eligibility. Details and account
checks are in the [multi-provider guide](docs/learning/multi-provider-llm.md#verified-configuration-and-capabilities).
Changing the allowlist requires reviewing model parameters and tests.

```sh
npm run start:dev
```

These read-only local requests never contact a provider:

```sh
curl -i http://127.0.0.1:3000/api/health
curl -i http://127.0.0.1:3000/api/chat/models
```

Health returns HTTP 200 and `{"status":"ok"}`. With both providers configured,
the catalog returns HTTP 200:

```json
{
  "models": [
    { "id": "groq-default", "provider": "groq", "label": "Groq" },
    { "id": "gemini-default", "provider": "gemini", "label": "Gemini" }
  ],
  "defaultModelId": "groq-default"
}
```

The following optional commands each send **one HTTP turn and up to three real
provider requests**, consuming provider
quota and potentially incurring cost depending on account settings. They are
provided for manual use; no live requests were executed during implementation.
Agents require explicit authorization before running them.

```sh
curl --max-time 70 -i http://127.0.0.1:3000/api/chat/message \
  -H 'Content-Type: application/json' \
  -d '{"message":"What is a moisturizer?","modelId":"groq-default"}'

curl --max-time 70 -i http://127.0.0.1:3000/api/chat/message \
  -H 'Content-Type: application/json' \
  -d '{"message":"What is a moisturizer?","modelId":"gemini-default"}'
```

Success is HTTP **200**, `{"answer":"...","outcome":"answer"}`. Other safe
outcomes are `refusal`, `clarification`, and `safety`, also with HTTP 200. Phase 2 `{ "message": "..." }`
requests remain valid and use the server default. The frontend must send public
aliases, never vendor IDs. Every request is independent: optional `history` supplies at most four complete
user/assistant pairs; the backend validates and selects recent pairs within its
budget. History is untrusted, including assistant-role entries. It is not persisted. Exact errors and safety-block behavior are documented
in [docs/api/chat.md](docs/api/chat.md).

For SSE, send the same body with `Accept: text/event-stream`. Classification,
provider generation and review finish before the first event; then approved
original chunks are sent as `start → delta(s) → complete`. Rejected candidates
never reach the browser. See the exact [SSE contract and full Fetch example](docs/api/chat-streaming.md).
This optional manual inspection consumes provider quota; it was not run here:

```sh
curl -N --max-time 70 http://127.0.0.1:3000/api/chat/message \
  -H 'Accept: text/event-stream' -H 'Content-Type: application/json' \
  -d '{"message":"What is a moisturizer?","modelId":"gemini-default","history":[]}'
```

Curl inspects the protocol; it does not prove browser/proxy behavior. Without SSE
Accept, the existing JSON result remains unchanged. Unsupported Accept returns 406. Fetch must handle JSON HTTP errors before headers, terminal SSE errors after
headers, and EOF without complete as incomplete. AbortController cancels local
work; it cannot promise remote cancellation or zero charges.

For a compiled local run, use `npm run build` then `npm run start:prod`.
The script name does not authorize public deployment. Stop with Ctrl+C.

## Environment configuration

| Variable                          | Default                         | Validation                                                                              |
| --------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------- |
| `PORT`                            | `3000` when absent              | Decimal integer 1..65535.                                                               |
| `FRONTEND_ORIGIN`                 | CORS disabled when absent/empty | One exact serialized HTTP(S) origin.                                                    |
| `GROQ_API_KEY`                    | None                            | Required if any Groq setting exists; nonempty, no whitespace.                           |
| `GROQ_MODEL`                      | None                            | Exactly `openai/gpt-oss-20b` when Groq is configured.                                   |
| `GROQ_TIMEOUT_MS`                 | `20000` for enabled Groq        | Decimal integer 1000..60000.                                                            |
| `GROQ_MAX_OUTPUT_TOKENS`          | `512` for enabled Groq          | Decimal integer 1..2048; includes reasoning.                                            |
| `GEMINI_API_KEY`                  | None                            | Required if any Gemini setting exists; nonempty, no whitespace.                         |
| `GEMINI_MODEL`                    | None                            | Exactly `gemini-3.5-flash-lite` when Gemini is configured.                              |
| `GEMINI_TIMEOUT_MS`               | `20000` for enabled Gemini      | Decimal integer 1000..60000.                                                            |
| `GEMINI_MAX_OUTPUT_TOKENS`        | `512` for enabled Gemini        | Decimal integer 1..2048; thinking may consume output budget.                            |
| `CHAT_TURN_TIMEOUT_MS`            | `60000`                         | Decimal integer 1000..60000 for the entire turn; client default 70000 ms.               |
| `CHAT_CONTEXT_BUDGET`             | `65536`                         | Estimated per-call input + reservations; 8192..98304, also must fit fixed review costs. |
| `CHAT_DECISION_MAX_OUTPUT_TOKENS` | `2048`                          | Decimal integer 1024..4096; includes reasoning/thinking allowance.                      |
| `CHAT_REVIEW_MAX_OUTPUT_TOKENS`   | `2048`                          | Decimal integer 1024..4096; includes reasoning/thinking allowance.                      |

Database/auth settings are now required: `DATABASE_URL` must identify a PostgreSQL
database, `AUTH_JWT_SECRET` must be 64 hex characters containing independently
generated 32-byte key material, and `AUTH_COOKIE_SECURE` defaults to true. False is
allowed only with a loopback HTTP frontend origin. `POSTGRES_PASSWORD` is consumed
by Compose, not the Nest application. See [.env.example](.env.example).

There are no enable flags. A provider is disabled only when **all four of its
settings are absent**. Any supplied setting, including an empty value or a budget
alone, opts it into validation. Both key and approved model are then required.
Partial configuration fails startup without echoing values. At least one provider
must be configured; there is no health-only mode. Groq is the default if enabled;
otherwise Gemini is the sole default. Startup, catalog and health make no external
calls. Syntactically valid credentials can still fail at generation time.

Numeric settings reject empty, signed, fractional, exponential and whitespace-padded
values. Gemini uses minimal thinking with thoughts excluded, not a promise of zero
thinking tokens. A short budget can still truncate output, returning 502.

Both approved models support native schema-constrained decisions. Classification,
generation and review use the same selected adapter/model. There is no structured
model substitution, cross-provider fallback or automatic retry. See
[verified capabilities](docs/learning/structured-outputs.md#verified-provider-mapping).
Context budgeting reserves a worst-case serialized 8000-unit candidate for review;
oldest complete pairs are dropped until every call fits. Impossible fixed costs
fail startup; an oversized current turn for an otherwise valid budget returns 400.
[Context estimation](docs/learning/context-management.md) distinguishes the UTF-8
heuristic from actual tokens and reported usage.

`ConfigModule` reads `.env` from the repository root; process settings take
precedence. Restart after changes. Validated configuration is used without later
fallback to unvalidated process values. Real keys were neither read nor created.

Browser session setup: use the exact local frontend origin, for example
`http://localhost:5173`, with no trailing slash, path, credentials, query, fragment,
wildcard or list. Scheme/host/port must match; explicit default ports and uppercase
hosts are rejected. Credentialed CORS is now enabled only for this exact origin. All auth POSTs additionally require the Origin and `X-Requested-With: HealthBeautyAI` checks. See the [auth contract](docs/api/auth.md).

## Checks

On 2026-12-30 with Node 26.13.1/npm 11.20.0, **451 unit tests**, **204 HTTP
regressions** without PostgreSQL and **49 opt-in PostgreSQL/HTTP tests** passed.
The latter include 40 Phase 6 tests and [9 Phase 8D tests](test/phase8d.database.e2e-spec.ts).
Prisma 7.10.1 validated the schema, generated the client and applied both tracked
migrations on an empty disposable PostgreSQL 17.7 database. Migration status was
current and the schema comparison reported no difference. Lint and typecheck passed.

The opt-in `npm run test:db` requires the separate disposable PostgreSQL instance;
see [commands and evidence](docs/learning/accounts-persistence.md#disposable-integration-database).
Default HTTP runs skip those 49 database tests, which were run separately.
No live model calls, Node 22 run or frontend browser/proxy integration were performed.

```sh
npm run db:generate
npm run typecheck
npm run lint
npm run format:check
npm run test:ci
npm run test:e2e -- --runInBand
npm run build
```

Unit tests use synthetic ports and mocked SDKs. HTTP tests replace `MODEL_REGISTRY`
with configured fake text/decision capabilities, and block external fetches.
Unit tests also block external fetch unless a test explicitly supplies an in-memory response. Bootstrap tests use
the real composition for Groq-only, Gemini-only and both, with synthetic settings;
they verify catalog/health never perform inference. Tests do not require real
secrets. Both bootstrap and E2E share [configureApp](src/configure-app.ts).
Local socket/Watchman access may require sandbox permission; `--watchman=false`
can be supplied to Jest when needed.

Installed SDK [wire tests](src/modules/llm/adapters/provider-wire.spec.ts) exercise
both SDKs with in-memory `fetch`: structured schema serialization, provider SSE parsing and one attempt
on 429. This is not a live integration test. See the
[synthetic evaluation procedure](docs/learning/guardrails.md#opt-in-live-evaluation-procedure);
live requests are manual, capped and never part of CI.

`npm test`, `test:watch`, `test:cov`, `format` and `lint:fix` remain available.
The latter two rewrite files; check scripts do not. Agent instructions are excluded
from formatting.

The 2026-12-22 production audit (`npm audit --omit=dev`) reports **0 findings**.
The full install audit still reports **20 development-tool findings** (19 moderate,
1 critical). The existing development `cross-spawn` remains unchanged. Newly
introduced Prisma/Argon2 paths use scoped same-major overrides for patched
`effect` 3.22.1, `mysql2` 3.25.0 and `cross-spawn` 7.1.1; see the
[dependency rationale](docs/learning/accounts-persistence.md#dependency-audit).
No forced audit fix or unrelated direct dependency upgrade was applied.

## Documentation and limitations

- [Accounts/database learning guide](docs/learning/accounts-persistence.md) and [session/turn ADR](docs/adr/005-account-sessions-and-atomic-turns.md)
- [Operation receipts, retries and storage costs](docs/adr/006-conversation-operation-receipts.md)
- [Auth API](docs/api/auth.md) and [private conversations API](docs/api/conversations.md)
- [Reviewed SSE contract](docs/api/chat-streaming.md) and [streaming learning guide](docs/learning/llm-streaming.md)
- [Frontend chat contract](docs/api/chat.md) and [health contract](docs/api/health.md)
- [Architecture and DI](docs/architecture/overview.md)
- [Call sequence and viewing Mermaid diagrams in the editor](docs/architecture/overview.md#viewing-these-diagrams-in-an-editor)
- [Context budget flow and worked calculations](docs/learning/context-management.md#selection-flow)
- [Chat module](docs/modules/chat.md)
- [Prompt engineering](docs/learning/prompt-engineering.md)
- [Structured outputs](docs/learning/structured-outputs.md)
- [Context management](docs/learning/context-management.md)
- [Guardrails and evaluation](docs/learning/guardrails.md)
- [Stateless pipeline decision](docs/adr/003-stateless-guardrail-pipeline.md)
- [Multi-provider mechanisms and fake-adapter exercise](docs/learning/multi-provider-llm.md)
- [Groq integration details](docs/learning/llm-integration.md)
- [NestJS foundation](docs/learning/nestjs-foundation.md)
- [TypeScript configuration](docs/learning/typescript-configuration.md)
- [Model registry decision](docs/adr/002-configured-model-registry.md)
- [Agent instructions](AGENTS.md) and [documentation guidelines](docs/agent/documentation-guidelines.md)

No live generation, account-specific quota, or frontend browser/proxy integration
was verified. No commits, pushes or deployments were performed. Provider retention
is separate from backend deletion. There is no exactly-once inference guarantee:
concurrent requests can consume quota before a revision conflict, and a commit can
win a late cancellation. Reconcile uncertain private delivery by clientTurnId.

Auth throttling is per-process/IP only; guest/private generation still needs
public-deployment abuse controls. Expired session records have no automatic purge
job yet. Metadata receipts accumulate until account deletion. Try the
[lost acknowledgement exercise](docs/learning/accounts-persistence.md#lost-acknowledgement-exercise)
before connecting the Phase 8E client.
