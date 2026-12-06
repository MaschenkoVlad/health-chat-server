# Architecture overview

## Implemented: Phase 2A

One NestJS process with Express forms a modular monolith. The Vue frontend is a
separate repository, connected only by HTTP contracts. Health owns liveness;
Chat owns single-message orchestration and the outbound generation contract.
Groq is the only implemented provider.

| File                                                                                              | Responsibility                                                              |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| [main.ts](../../src/main.ts)                                                                      | Creates the app, applies shared HTTP setup, listens on `127.0.0.1`.         |
| [app.module.ts](../../src/app.module.ts)                                                          | Root composition: configured `ConfigModule`, `HealthModule`, `ChatModule`.  |
| [environment.ts](../../src/config/environment.ts)                                                 | Validates settings, one approved model, timeout/output budgets.             |
| [configure-app.ts](../../src/configure-app.ts)                                                    | Shared `/api` prefix, DTO validation, safe error filter and exact CORS.     |
| [request-error.filter.ts](../../src/http/request-error.filter.ts)                                 | Sanitizes parser/validation/unknown failures; preserves mapped HTTP errors. |
| [health.controller.ts](../../src/modules/health/health.controller.ts)                             | Static liveness without dependencies or state.                              |
| [chat.module.ts](../../src/modules/chat/chat.module.ts)                                           | Binds the port to Groq and constructs the use case using factories.         |
| [chat.controller.ts](../../src/modules/chat/presentation/controllers/chat.controller.ts)          | Inbound HTTP adapter; maps application errors to HTTP.                      |
| [send-message.dto.ts](../../src/modules/chat/presentation/dto/send-message.dto.ts)                | Trims and validates message shape and size.                                 |
| [send-message.use-case.ts](../../src/modules/chat/application/use-cases/send-message.use-case.ts) | Plain TypeScript orchestration, server prompt plus user text.               |
| [text-generation.port.ts](../../src/modules/chat/application/ports/text-generation.port.ts)       | Single outbound contract and runtime `Symbol`.                              |
| [text-generation.error.ts](../../src/modules/chat/application/ports/text-generation.error.ts)     | Sanitized, provider-independent error categories.                           |
| [health-beauty.prompt.ts](../../src/modules/chat/application/prompts/health-beauty.prompt.ts)     | Server-owned English prompt v1; behavior is not guaranteed.                 |
| [groq.adapter.ts](../../src/modules/llm/adapters/groq.adapter.ts)                                 | SDK configuration, Groq request/result/error mapping.                       |

## Runtime flow and dependency direction

```mermaid
flowchart LR
  HTTP[POST /api/chat/message] --> DTO[ValidationPipe + DTO]
  DTO --> Controller[ChatController]
  Controller --> UseCase[SendMessageUseCase]
  UseCase --> Port[TextGenerationPort]
  Port --> Adapter[Injected GroqAdapter]
  Adapter --> SDK[OpenAI SDK with Groq URL]
  SDK --> API[Groq Chat Completions]
```

The diagram shows runtime calls. Source dependencies point inward: both use case
and adapter import the application-owned port. The use case imports no adapter,
NestJS, HTTP DTO or SDK. The adapter translates SDK types/errors before returning.
HTTP status codes live in presentation, not in the core.

The concrete `SendMessageUseCase.execute` method is the **inbound application
boundary**; a second interface adds no useful seam. `ChatController` is its
inbound adapter. `TextGenerationPort` is an **outbound port**, expressing a service
the application needs. `GroqAdapter` is its outbound implementation. This applies
the dependency inversion principle (DIP): orchestration depends on an abstraction
it owns, rather than on the external API implementation.

## DI binding

TypeScript interfaces disappear during compilation. Nest cannot use
`TextGenerationPort` as a runtime lookup key. The single exported
`TEXT_GENERATION_PORT` symbol survives compilation. `ChatModule` registers:

1. `provide: TEXT_GENERATION_PORT`, injecting `ConfigService` into a `useFactory`
   that constructs `GroqAdapter` with validated settings.
2. `provide: SendMessageUseCase`, injecting that symbol into a `useFactory` that
   constructs the plain use case.
3. `ChatController`, which receives the use-case class through constructor DI.

Only composition selects the concrete adapter. There is no registry, service
locator, circular import, duplicate contract or empty LLM module. The adapter
directory contains real infrastructure without requiring its own Nest module.
Chat exports no providers because no other module needs them.

Unit tests instantiate the use case with a fake port. HTTP tests use
`overrideProvider(TEXT_GENERATION_PORT).useValue(fake)` before compilation, so the
real adapter factory is replaced. See [chat.e2e-spec.ts](../../test/chat.e2e-spec.ts)
and the [DI exercise](../learning/llm-integration.md#self-check).

## Startup, lifecycle and security

Startup is `main → NestFactory.create(AppModule) → configuration validation/module
composition → configureApp → listen`. Client construction makes no provider call.
`skipProcessEnv: true` prevents later lookups from falling back to unvalidated
environment values; initial validation still includes process values.
`ChatModule` imports `ConfigModule` for the shared configuration provider.

Health remains dependency-free liveness, not Groq readiness. Startup requires
Groq settings even when only health is queried. HTTP contracts are canonical in
[chat](../api/chat.md) and [health](../api/health.md); Markdown fulfills this phase's
contract needs without adding Swagger tooling.

The singleton use case and adapter retain dependencies/configuration, never
messages. Content exists transiently during generation; no history, database or
raw-content logs exist. SDK logging is explicitly disabled even if `OPENAI_LOG`
is set externally. Errors are reconstructed without raw causes, bodies or headers.
The global filter also suppresses raw parser and unknown exception logging.
No metrics or token accounting are claimed.

The app is loopback-only and must not be publicly deployed yet. CORS is unchanged
and is neither authorization nor rate limiting. Tests of role separation do not
prove medical safety or prompt-injection resistance. See the
[safety limits](../learning/llm-integration.md#safety-and-privacy-limits).

## Verification and planned work

[Configuration tests](../../src/config/environment.spec.ts),
[use-case tests](../../src/modules/chat/application/use-cases/send-message.use-case.spec.ts),
[mocked adapter tests](../../src/modules/llm/adapters/groq.adapter.spec.ts), and
[HTTP tests](../../test/chat.e2e-spec.ts) cover these boundaries.
[Health tests](../../test/health.e2e-spec.ts) preserve liveness, prefix and CORS.
All use synthetic data and make no real provider calls.

The [bootstrap test](../../test/bootstrap.e2e-spec.ts) also exercises the real
adapter factory with fake credentials and blocked external fetches; construction
and health must make no provider request. A raw body shape check precedes standard
DTO transformation so reserved extra keys are rejected consistently.

Gemini, streaming, classification/output safety checks, context, persistence/auth,
sync, tools and RAG remain planned. A Gemini adapter can implement the same text
port; composition and configuration will change while the use case stays intact.
Model behavior/capabilities still need independent verification. No silent
fallback is authorized. The [foundation ADR](../adr/001-foundation-toolchain.md)
remains unchanged history.
