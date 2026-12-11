# Health & Beauty AI Assistant — Backend

Phase 3 adds Gemini and explicit model selection to the existing single-turn
NestJS REST chat. Groq remains the default when configured. The separate Vue
frontend communicates through the [canonical chat contract](docs/api/chat.md);
its repository has not been changed.

**Local educational prototype only. Public deployment is not permitted yet.**
The app binds to `127.0.0.1`. Prompt instructions and provider filters do not
establish medical safety, topic enforcement or injection resistance. Use synthetic
examples. No database, history, authentication, streaming, classifier, tools or RAG
is implemented. Next learning step: context and guardrails.

## Prerequisites and versions

Use Node.js 22.15.0 or a newer 22.x release and npm 10.9.2 or a newer 10.x release.
Checks use Node 22.15.0/npm 10.9.2. Direct versions are pinned in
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
cp -n .env.example .env
```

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

These are the only approved vendor IDs. They were checked against official model,
pricing and API documentation on **2026-12-07**. Public catalog presence does not
prove access or remaining quota in your account. Gemini's pricing lists free-tier
text usage for this model, subject to limits. Details and verification sources are
in the [multi-provider guide](docs/learning/multi-provider-llm.md#verified-models-and-account-checks).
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

The following optional commands each send **one real request**, consuming provider
quota and potentially incurring cost depending on account settings. They are
provided for manual use; no live requests were executed during implementation.
Agents require explicit authorization before running them.

```sh
curl -i http://127.0.0.1:3000/api/chat/message \
  -H 'Content-Type: application/json' \
  -d '{"message":"What is a moisturizer?","modelId":"groq-default"}'

curl -i http://127.0.0.1:3000/api/chat/message \
  -H 'Content-Type: application/json' \
  -d '{"message":"What is a moisturizer?","modelId":"gemini-default"}'
```

Success is HTTP **200**, `{"answer":"..."}`. Phase 2 `{ "message": "..." }`
requests remain valid and use the server default. The frontend must send public
aliases, never vendor IDs. Every request is independent: displayed chat history
is not sent to either model. Exact errors and safety-block behavior are documented
in [docs/api/chat.md](docs/api/chat.md).

For a compiled local run, use `npm run build` then `npm run start:prod`.
The script name does not authorize public deployment. Stop with Ctrl+C.

## Environment configuration

| Variable                   | Default                         | Validation                                                      |
| -------------------------- | ------------------------------- | --------------------------------------------------------------- |
| `PORT`                     | `3000` when absent              | Decimal integer 1..65535.                                       |
| `FRONTEND_ORIGIN`          | CORS disabled when absent/empty | One exact serialized HTTP(S) origin.                            |
| `GROQ_API_KEY`             | None                            | Required if any Groq setting exists; nonempty, no whitespace.   |
| `GROQ_MODEL`               | None                            | Exactly `openai/gpt-oss-20b` when Groq is configured.           |
| `GROQ_TIMEOUT_MS`          | `20000` for enabled Groq        | Decimal integer 1000..60000.                                    |
| `GROQ_MAX_OUTPUT_TOKENS`   | `512` for enabled Groq          | Decimal integer 1..2048; includes reasoning.                    |
| `GEMINI_API_KEY`           | None                            | Required if any Gemini setting exists; nonempty, no whitespace. |
| `GEMINI_MODEL`             | None                            | Exactly `gemini-3.5-flash-lite` when Gemini is configured.      |
| `GEMINI_TIMEOUT_MS`        | `20000` for enabled Gemini      | Decimal integer 1000..60000.                                    |
| `GEMINI_MAX_OUTPUT_TOKENS` | `512` for enabled Gemini        | Decimal integer 1..2048; thinking may consume output budget.    |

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

`ConfigModule` reads `.env` from the repository root; process settings take
precedence. Restart after changes. Validated configuration is used without later
fallback to unvalidated process values. Real keys were neither read nor created.

CORS behavior is unchanged: use the exact local frontend origin, for example
`http://localhost:5173`, with no trailing slash, path, credentials, query, fragment,
wildcard or list. Scheme/host/port must match; explicit default ports and uppercase
hosts are rejected. Credentials remain disabled. CORS is not authentication or
abuse protection. See the [health contract](docs/api/health.md#cors).

## Checks

```sh
npm run typecheck
npm run lint
npm run format:check
npm run test:ci
npm run test:e2e -- --runInBand
npm run build
```

Unit tests use synthetic ports and mocked SDKs. HTTP tests replace `MODEL_REGISTRY`
with configured fake generators, and block external fetches. Bootstrap tests use
the real composition for Groq-only, Gemini-only and both, with synthetic settings;
they verify catalog/health never perform inference. Tests do not require real
secrets. Both bootstrap and E2E share [configureApp](src/configure-app.ts).
Local socket/Watchman access may require sandbox permission; `--watchman=false`
can be supplied to Jest when needed.

The installed Gemini SDK was also exercised with an in-memory `fetch` replacement:
request serialization, completed-text normalization and a single attempt on 429
were verified without network traffic. This is not a live integration test.

`npm test`, `test:watch`, `test:cov`, `format` and `lint:fix` remain available.
The latter two rewrite files; check scripts do not. Agent instructions are excluded
from formatting.

The 2026-12-07 audit found **0 production vulnerabilities** and **20 development
findings** (19 moderate, 1 critical). The critical finding concerns Windows command
injection in existing `cross-spawn` 7.0.6; that version was already in the Phase 2
lockfile. No forced audit fix, unrelated dependency upgrade or override was applied.

## Documentation and limitations

- [Frontend chat contract](docs/api/chat.md) and [health contract](docs/api/health.md)
- [Architecture and DI](docs/architecture/overview.md)
- [Chat module](docs/modules/chat.md)
- [Multi-provider mechanisms and fake-adapter exercise](docs/learning/multi-provider-llm.md)
- [Groq integration details](docs/learning/llm-integration.md)
- [NestJS foundation](docs/learning/nestjs-foundation.md)
- [TypeScript configuration](docs/learning/typescript-configuration.md)
- [Model registry decision](docs/adr/002-configured-model-registry.md)
- [Agent instructions](AGENTS.md) and [documentation guidelines](docs/agent/documentation-guidelines.md)

No live generation or account-specific quota was verified. No billing changes,
commits, pushes or deployments were performed. Backend statelessness does not
imply zero provider retention; review [privacy and terms](docs/learning/multi-provider-llm.md#safety-and-privacy).
There is no retry, cross-provider fallback, usage reporting or idempotency guarantee.
Local cancellation cannot guarantee upstream execution or charging stopped.
