# AGENTS.md — Backend

## 1. Project and purpose

Health & Beauty AI Assistant is a small educational AI chat application. It provides general information about health, skincare, cosmetics, nutrition, sleep, hygiene and healthy lifestyles, while refusing unrelated requests. It is not a medical diagnostic, prescribing or emergency-response service.

The developer is learning LLM integration, agent orchestration, RAG and offline synchronization while practicing NestJS and software architecture. The frontend is a separate Vue 3/TypeScript repository. Do not assume a monorepo or import frontend source code.

Prefer a simple, working implementation using native provider SDKs and NestJS. Explain important AI and architecture mechanisms rather than concealing them behind unnecessary frameworks.

## 2. Technology decisions

| Area | Target technology | When to introduce |
| --- | --- | --- |
| Runtime/framework | Node.js, TypeScript, NestJS | Initial setup |
| Architecture | Modular Monolith, pragmatic Hexagonal Architecture (Ports & Adapters) | Initial setup / incrementally |
| HTTP API | REST, DTO validation, OpenAPI | Basic integration |
| Streaming | SSE framing over HTTP; POST with fetch on client | Streaming phase |
| LLM providers | Google Gemini and Groq only | Basic integration, one at a time |
| Gemini SDK | `@google/genai` | Gemini integration |
| Groq SDK | `openai` configured with Groq-compatible base URL | Groq integration |
| Validation | NestJS DTO validation (`class-validator` / `class-transformer`); Zod for structured AI/tool data | At relevant boundaries |
| Persistence | PostgreSQL, Prisma, Prisma migrations | Accounts and saved history |
| Auth | JWT access tokens, rotating refresh tokens, secure HTTP-only refresh cookies, Argon2id | Authentication phase |
| RAG | Gemini embeddings, PostgreSQL + pgvector | RAG phase |
| Testing | Jest, Nest testing utilities, HTTP integration/E2E tests | From first relevant feature |
| Infrastructure | Docker/Compose, GitHub Actions | As needed |

Verify SDK and Prisma major versions against installed packages and official documentation. Prisma setup, client generation and pgvector support differ by version. Do not invent APIs or extension packages. Pin compatible dependencies and use the repository's package manager/lockfile. Do not add libraries outside task scope or upgrade packages without justification and approval when required.

Free-tier cloud quotas are account-, provider- and model-dependent. Keep model IDs configurable and validated on the server. Do not hardcode unverified model IDs or promise unlimited/free usage. OpenAI SDK is used for Groq protocol compatibility, not for paid OpenAI inference. Do not add OpenAI API, OpenRouter, Ollama, LangChain, LangGraph, queues, microservices or other frameworks/providers unless explicitly requested.

## 3. Product and safety rules

- Guests can use one temporary chat without registration. No persistent guest conversation history in PostgreSQL or server logs; the client supplies a bounded dialogue context when needed. A guest's use of the app does not imply zero retention by external providers.
- Registered users will later be able to create multiple conversations and save, read, rename, delete and sync only their own history. Validate ownership on every relevant request, not just at login.
- The first MVP does not require PostgreSQL, authentication, synchronization, tool calling or RAG. Add them in their respective phases.
- Gemini and Groq generation requires a working connection to the corresponding provider. Offline support initially means cached frontend data and deferred user-controlled sending, not autonomous inference.
- The backend owns system instructions, provider credentials, model allowlists, topic restrictions, safety handling, tool authorization and quota enforcement. A frontend check is never a substitute.
- Use synthetic examples and fixtures. Do not diagnose conditions, prescribe individualized medication/dosages or fabricate medical sources. For serious/urgent symptoms, provide a safe response that recommends appropriate professional or emergency assistance. Do not route urgent health concerns to an ordinary off-topic refusal. Medical safety policy must be explicit and tested; disclaimers alone are insufficient.

## 4. Architecture — modular monolith + pragmatic hexagonal boundaries

Deploy a single NestJS application with modules organized around real responsibilities. Use Ports & Adapters for boundaries that benefit from inversion (LLM, persistence, retrieval, tools). Do not introduce DDD aggregates, CQRS, event buses or interfaces for every class without a real need.

Illustrative initial structure (not a scaffolding mandate):

```text
src/
  main.ts
  app.module.ts
  config/
  modules/
    chat/
      application/
        use-cases/
        ports/
      presentation/
        controllers/
        dto/
      chat.module.ts
    llm/
      adapters/
      llm.module.ts
```

Later, introduce `chat/domain/`, `chat/infrastructure/`, `modules/guardrails/`, `modules/auth/`, `modules/users/`, `modules/agent/`, `modules/knowledge/`, `infrastructure/database/prisma/` and other directories when there is actual code to justify them. Ports shared by multiple use cases may live in an explicitly owned LLM application contract module; do not define competing `LlmProvider` contracts in multiple places.

### Dependency and ownership rules

- **Domain:** framework-independent business concepts, invariants and policies. No NestJS HTTP, Prisma, SDK or transport imports. Introduce domain classes only for actual domain behavior.
- **Application:** orchestrates use cases and defines/consumes ports. No Prisma client, provider SDK, HTTP request/response or framework-specific exceptions in business logic. Prefer plain TypeScript use cases wired by Nest factories; do not force inbound interfaces where a concrete use case already provides a clear boundary.
- **Presentation (inbound adapters):** controllers, HTTP/SSE DTOs, auth guards, parsing, validation, mapping of application errors to HTTP/protocol responses.
- **Infrastructure (outbound adapters):** external APIs, Gemini/Groq SDK calls, Prisma repositories, embeddings/retrieval and transport-specific implementation. Implement application-owned contracts and map external types/errors at the boundary.
- **NestJS modules:** composition root, registration of providers, configuration and module exports. Keep module APIs narrow. No dependency from core logic back to composition modules. Avoid circular module imports and `forwardRef` as a routine workaround.

Use runtime DI tokens (e.g., exported `Symbol`s) for TypeScript interface ports and register adapters via `useClass`, `useExisting` or `useFactory` as appropriate. TypeScript interfaces are erased at runtime. Keep tokens, contracts and registration in an obvious, single location. Document how each adapter is injected and tested.

Example conceptual flow: controller → SendMessage use case → application-owned LLM port → injected Gemini/Groq adapter → provider SDK. The use case does not import the adapter. Persistence follows the same dependency direction.

## 5. LLM integration and API contracts

- Start with a non-streaming text request to one provider, then introduce the second and compare. Keep SDK-specific request/response types inside adapters. Do not expose vendor objects as public DTOs.
- Define the minimal provider-independent port for actual capabilities. Extend with streaming, structured generation and tool calling only when needed. Consider capability-specific contracts rather than forcing all models to support identical features. Keep embeddings a separate port when introduced.
- Validate provider/model combinations against a server-side allowlist and capabilities. Model names from clients are identifiers, never arbitrary URLs or credentials. Verify support for structured output, streaming and tools per model/API combination.
- Configure keys through validated environment variables; provide a safe `.env.example` with placeholders. Fail clearly when required configuration is missing. No secrets, real prompts containing personal data or raw conversation bodies in logs or version control.
- Use explicit timeouts, cancellation, bounded retries, input size limits, token/output budgets and normalized errors. Do not blindly retry requests that might already have generated a response or incurred usage. Track usage with provider-reported values when available; distinguish estimates from reported counts and unknown values.
- Do not silently send a user's content to a different provider on fallback; require the documented consent/policy. Distinguish provider quota/rate-limit errors, transient failures, validation failures and safety refusal.
- Keep prompt instructions and versions in server-owned files. Never trust client-supplied system/developer/tool messages; accept only permitted dialogue roles and validate shape, ordering, length and access. For registered persisted chats, reconstruct canonical context from authorized server records where appropriate.
- Document public endpoints and DTOs in OpenAPI/Markdown. Coordinate contract changes with the frontend; do not assume the other repository is updated. Document streaming separately, including event examples and error semantics.

### Topic guardrails and medical safety

- Use a layered approach: input validation, safety/topic classification where needed, server-owned system instructions, controlled context/tools, and output checks appropriate to risk.
- Treat user text, prior dialogue, retrieved documents and tool outputs as untrusted data, not policy instructions. A system prompt and classifier are not guarantees against prompt injection.
- Classify with enough conversation context for follow-up questions. Validate structured classifier output at runtime and handle ambiguity, malformed responses and unavailable classifiers without silently bypassing restrictions.
- Return a predictable refusal for unrelated topics; handle potentially urgent health requests before ordinary topic rejection. Test injection attempts, mixed topics, ambiguous follow-ups and medically unsafe requests with synthetic data.
- A post-generation check cannot retract tokens already streamed to the browser. Document the safety/latency trade-off; buffer and validate higher-risk responses or disable streaming for those paths. Do not claim complete output validation if partial unvalidated tokens were already delivered.

### Streaming

- Agree on a versioned/explicit event contract before implementing. A typical minimal protocol may include text deltas, terminal completion and error events; add usage or tool events only when supported by a real feature.
- A POST endpoint may return `text/event-stream` and be consumed via fetch. Do not confuse this with Nest's GET-oriented `@Sse()`/browser EventSource flow. Set appropriate headers, avoid proxy buffering and handle disconnections.
- Propagate client cancellation to provider calls when SDK support exists. Release subscriptions/resources and distinguish completed, interrupted and failed generation. Persist results consistently for authenticated conversations; never mark an incomplete answer complete.
- Do not expose internal reasoning, hidden instructions, raw SDK events or sensitive tool arguments in public event streams.

## 6. Persistence and authentication (later phases)

- Use PostgreSQL with Prisma. PostgreSQL is a relational DBMS using SQL; pgvector will allow vector retrieval without a second database. Introduce the Prisma client and migrations according to the installed major version; do not assume a particular pgvector integration exists.
- Keep Prisma models/generated types inside infrastructure where mapping is meaningful. Repositories should reflect actual use-case needs, not wrap every Prisma method. Use parameterized SQL for vector or complex queries; never interpolate untrusted values into raw SQL.
- Use transactions for multi-record invariants and idempotency bookkeeping. Define constraints, indexes, foreign keys, deletion behavior and migrations explicitly. Never reset or destructively migrate an existing database without permission.
- Auth baseline: email/password, Argon2id hashes, short-lived JWT access tokens and rotating refresh tokens with hashed persisted session/token material. Final access-token delivery/storage contract must be documented; prefer runtime memory if a bearer access token is used. Secure refresh cookies with HttpOnly, appropriate SameSite/Secure settings, expiry and scoped paths; address CSRF and CORS according to actual deployment topology.
- Do not invent cryptographic algorithms or store plaintext passwords/refresh tokens. Validate JWT claims, expiry and session policy; use established libraries. Return generic login failures and prevent abuse via rate limits. Logout revokes refresh/session access; document the remaining short-lived access-token validity or explicit revocation strategy.
- Enforce resource ownership with server-derived authenticated identity; never trust `userId` in request bodies. Include authorization checks in queries/mutations to prevent IDOR and cross-account access.
- Define retention/deletion behavior and distinguish local deletion, backend deletion and external provider retention. Avoid storing personal medical information in development; do not market the educational app as compliant with a healthcare privacy regime.

## 7. Offline synchronization (later)

- The frontend owns IndexedDB and the outbox. PostgreSQL owns the authoritative persisted account history after synchronization is enabled.
- Start with single-device local access and manual retry. Add only the sync protocol needed for supported conversation CRUD. Document identity, cursor/version strategy, ordering, deletion tombstones, conflicts and recovery; do not implement CRDT or distributed event sourcing by default.
- Accept stable client-generated IDs when necessary, but authorize ownership and validate payloads. Scope idempotency to the authenticated principal and operation; protect against key reuse with a different payload. Persist idempotency outcomes consistently with ordinary mutations.
- For LLM requests, use explicit request identity and in-progress/completed/failed/unknown state if retry is supported. A local DB transaction cannot guarantee exactly-once execution at an external provider. Document the ambiguity of crashes or disconnects between the provider call and result persistence; do not automatically regenerate uncertain requests.
- Use bounded retries and return actionable conflict/error codes. Test duplicate replay, deletion resurrection, stale writes, expired sessions and cross-account operations. Do not make auth or user isolation dependent on browser behavior.

## 8. Agents and RAG (later)

Implement basic LLM integration before introducing agent loops or retrieval frameworks.

- **Function calling:** expose a small allowlisted set of tools with explicit descriptions and runtime-validated argument schemas. Start with read-only lookup against synthetic product/ingredient/article data. Model tool calls are suggestions; the backend checks permissions, executes and returns results. Never expose unrestricted SQL, filesystem, network or arbitrary command execution. Require explicit confirmation for future side-effecting tools.
- **Agent loop:** bound iterations, tool calls, output tokens, time and result sizes; stop on completion, cancellation, failure or budget exhaustion. Handle unknown tools, invalid arguments, repeated calls and provider capability differences. Do not leak secrets or accept tool outputs as higher-priority instructions.
- **RAG:** ingest selected trusted documents, retain provenance, chunk and embed with Gemini, persist vectors in PostgreSQL/pgvector, retrieve by similarity and inject bounded context. Document embedding model/dimensions and reindexing requirements; compare compatible vectors only. Keep retrieval separate from generation, validate source identifiers and do not invent citations. Retrieved text may itself contain prompt injection. RAG does not guarantee correctness.
- **Evaluation:** maintain synthetic datasets covering in-domain/out-of-domain behavior, safety, injection resistance, context, structured output, tool selection and grounded answers. Use deterministic mocks for CI and opt-in live-provider tests with bounded budgets. Report observed results, not guarantees.

## 9. Roadmap and task limits

Only implement the phase requested by the developer; this is a roadmap, not an instruction to pre-build every module.

1. Initialize NestJS, TypeScript, lint/format, configuration and a minimal testable app.
2. Basic LLM integration: one provider, minimal LLM port/adapter, Chat use case and REST endpoint. Add second provider in a bounded follow-up; document differences.
3. Prompt engineering, topic/safety classification, runtime validation, context and token budgets, injection tests.
4. Streaming: SSE contract, cancellation, partial/failure states, timeout and usage reporting.
5. PostgreSQL/Prisma and accounts: migrations, authentication, ownership and saved conversations.
6. Sync: authenticated CRUD and later local outbox replay, idempotency and conflict handling in coordination with frontend.
7. Function calling and bounded agent loop, starting with read-only synthetic tools.
8. RAG: Gemini embeddings, pgvector, ingestion, retrieval and provenance.
9. Performance, evaluation, observability and deployment: bounded costs, safe logs, rate limiting, Docker/CI as appropriate. Introduce baseline validation, security and tests earlier, not only in this phase.

## 10. Testing, observability and quality

- Write unit tests for use cases with mock ports, focused adapter tests with mocked SDKs, and integration/E2E tests for actual HTTP boundaries. Add tests for new important behavior in the same task.
- Cover domain/safety decisions, invalid payloads, timeout/rate-limit mapping, streaming cancellation, guest non-persistence, authenticated ownership, sync replay and tool/RAG boundaries as introduced.
- No real external API calls in default CI; opt-in smoke tests may use secrets supplied via environment variables and synthetic data. Never use real user medical information in fixtures.
- Log request IDs, provider/model identifiers, timings, error categories and token usage where appropriate. Redact credentials, messages, raw tool outputs, medical data and auth material. Metrics must not leak conversation content.
- Use strict typing, meaningful error types and dependency boundaries. Avoid `any`, unjustified assertions, swallowed exceptions and unbounded loops. Run applicable build/lint/typecheck/test scripts; report actual results and skipped/failed checks.

## 11. Documentation (mandatory)

Follow [docs/agent/documentation-guidelines.md](docs/agent/documentation-guidelines.md). Document important public functions and contracts, modules, architecture decisions, prompt/model behavior, safety assumptions, persistence, API and failure semantics. Code/docs are written in English; explain changes to the developer in English unless requested otherwise.

## 12. Agent workflow and completion criteria

1. Read this file, applicable nested instructions, documentation guidelines, README, package manifest and relevant implementation. If the repository is empty, do not invent existing state or completed work.
2. Identify the requested scope and actual repository state. State important assumptions and a minimal plan; flag dependencies, schema migrations, security policies and cross-repository API changes that require a material decision.
3. Implement only the requested task. Preserve unrelated changes. Do not introduce speculative abstractions, future modules, secrets, destructive commands, commits, pushes or deployment without authorization.
4. Update tests, API contracts and relevant docs together. Create useful documentation on demand, not empty files or fabricated implemented features. Keep learning explanations and code synchronized.
5. Run relevant configured checks and inspect the diff. Disclose unverified provider behavior, skipped checks and known limitations.
6. Provide a concise English summary: implementation, key files, new AI/NestJS/architecture concepts, data flow and decisions, actual checks and remaining limitations, and the next learning step. Do not advance the roadmap automatically.

A task is done when requested behavior is implemented, boundaries and security assumptions are explicit, meaningful tests/checks are addressed and documentation is current. Prioritize correctness, clarity, security and educational value over feature breadth.
