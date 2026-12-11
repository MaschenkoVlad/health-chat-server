# Architecture overview

## Implemented: Phase 3

One NestJS/Express process is a modular monolith. The separate Vue frontend
consumes the [chat](../api/chat.md) and [health](../api/health.md) HTTP contracts.
Health owns liveness. Chat owns orchestration, safe catalog metadata and the
provider-independent generation and registry ports. Groq and Gemini implement
the same single-turn text capability. No history, streaming, database, auth,
classifier, tools or RAG exists.

| File                                                                                                                                                                           | Responsibility                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| [main.ts](../../src/main.ts), [app.module.ts](../../src/app.module.ts)                                                                                                         | Bootstrap, configuration and module composition; loopback binding.                        |
| [environment.ts](../../src/config/environment.ts)                                                                                                                              | Optional complete provider configurations, allowlisted vendor IDs, bounded budgets.       |
| [configure-app.ts](../../src/configure-app.ts)                                                                                                                                 | Shared prefix, validation, exact CORS and safe error filter.                              |
| [chat.module.ts](../../src/modules/chat/chat.module.ts)                                                                                                                        | Constructs enabled adapters and injects one registry into plain use cases.                |
| [model-registry.port.ts](../../src/modules/chat/application/ports/model-registry.port.ts)                                                                                      | Application-owned resolver/catalog, metadata, runtime token and selection error.          |
| [configured-model-registry.ts](../../src/modules/llm/configured-model-registry.ts)                                                                                             | Map of public aliases to already-constructed generators and safe metadata.                |
| [text-generation.port.ts](../../src/modules/chat/application/ports/text-generation.port.ts)                                                                                    | Request and text/policy-block result; no SDK types.                                       |
| [text-generation.error.ts](../../src/modules/chat/application/ports/text-generation.error.ts)                                                                                  | Sanitized failure categories, independent of HTTP.                                        |
| [send-message.use-case.ts](../../src/modules/chat/application/use-cases/send-message.use-case.ts)                                                                              | Resolve alias, attach shared prompt, call one generator, map policy block to safe answer. |
| [list-models.use-case.ts](../../src/modules/chat/application/use-cases/list-models.use-case.ts)                                                                                | Reads safe catalog from the same registry.                                                |
| [chat.controller.ts](../../src/modules/chat/presentation/controllers/chat.controller.ts)                                                                                       | GET/POST HTTP boundary and application-error mapping.                                     |
| [send-message.dto.ts](../../src/modules/chat/presentation/dto/send-message.dto.ts), [chat-validation.pipe.ts](../../src/modules/chat/presentation/dto/chat-validation.pipe.ts) | Strict body shape, trimming, size/type validation, optional but non-null modelId.         |
| [groq.adapter.ts](../../src/modules/llm/adapters/groq.adapter.ts), [gemini.adapter.ts](../../src/modules/llm/adapters/gemini.adapter.ts)                                       | SDK requests, completion/policy/error normalization and deadlines.                        |

## Runtime flow and dependency direction

```mermaid
flowchart LR
  HTTP[POST message] --> Validation[DTO validation]
  Validation --> Controller[ChatController]
  Controller --> Send[SendMessageUseCase]
  Send --> Registry[ModelRegistryPort]
  Registry --> Generator[Selected TextGenerationPort]
  Generator --> Groq[GroqAdapter / Chat Completions]
  Generator --> Gemini[GeminiAdapter / generateContent]
  GET[GET models] --> List[ListModelsUseCase]
  List --> Registry
```

Exactly one generator executes per request. The registry returns a strategy; it
does not call both branches. Source dependencies point inward: adapters and
registry implement Chat's application contracts. The use cases import no NestJS,
configuration implementation, transport types or vendor SDK. Presentation maps
application errors to HTTP. No domain directory is needed for this orchestration.

## DI binding

TypeScript interfaces disappear at runtime. `MODEL_REGISTRY` is the sole exported
runtime `Symbol` for the configured resolver. It replaces the Phase 2
`TEXT_GENERATION_PORT` binding coherently; there is still only one generation
contract, and generators are registry entries rather than standalone DI lookups.

[ChatModule](../../src/modules/chat/chat.module.ts) imports `ConfigModule` and uses
three factories:

1. Inject `ConfigService`, construct only enabled adapters, and return a
   `ConfiguredModelRegistry`. Groq is first in catalog order and preferred as
   default; otherwise Gemini is default. No constructor contacts a provider.
2. Inject `MODEL_REGISTRY` and construct `SendMessageUseCase`.
3. Inject the same token and construct `ListModelsUseCase`.

Nest injects those use-case classes into `ChatController`. Chat exports nothing;
there is no extra empty LLM module, service locator, circular import or dynamic
plugin mechanism. The registry validates one stable alias per provider and returns
copies of metadata, never adapters or secrets, in its catalog.

A **factory constructs** configured objects at startup. A **registry looks up**
existing objects by alias at request time. Each adapter translates a vendor API,
and each selected generator is a **Strategy** implementing the same port. DI
supplies the registry to the consumer. With one fixed provider, a registry added
no value; explicit selection between two now needs a shared lookup and catalog.
See [ADR-002](../adr/002-configured-model-registry.md) and the
[learning guide](../learning/multi-provider-llm.md).

## Startup, lifecycle and security

Startup is configuration validation → module composition → shared HTTP setup →
listen. All four settings absent disables a provider; any partial configuration
fails. At least one provider is required, preserving the absence of a health-only
mode. `skipProcessEnv: true` prevents later reads from bypassing validated values.
Health is process liveness, never provider readiness. Catalog is configuration,
never a live quota/availability probe.

Singleton objects retain only dependencies/configuration. Prompts and messages
exist transiently for one generation; no guest history or raw-content logs are
created. Both providers receive the same unchanged server prompt v1. Clients
cannot supply system roles, history, vendor IDs, endpoints or generation options.
No errors trigger retry/fallback. SDK errors are rebuilt without raw causes,
headers or bodies; the global filter also sanitizes parser/unknown failures.

Provider policy blocks are normalized before any text is returned. The application
uses a [server-owned safe response](../../src/modules/chat/application/prompts/provider-block.response.ts),
including conditional urgent-care guidance. This does not constitute a classifier
or a semantic output safety check. Unknown/malformed/truncated responses fail.
HTTP disconnect cancellation remains deferred. See [failure semantics](../api/chat.md).

## Verification

[Configuration tests](../../src/config/environment.spec.ts),
[registry tests](../../src/modules/llm/configured-model-registry.spec.ts),
[use-case tests](../../src/modules/chat/application/use-cases/send-message.use-case.spec.ts),
[Groq tests](../../src/modules/llm/adapters/groq.adapter.spec.ts) and
[Gemini tests](../../src/modules/llm/adapters/gemini.adapter.spec.ts) cover the core
boundaries with synthetic fixtures. [HTTP tests](../../test/chat.e2e-spec.ts)
override `MODEL_REGISTRY` with fake generators. [Bootstrap tests](../../test/bootstrap.e2e-spec.ts)
exercise real composition for all enabled-provider combinations and block fetch.
[Health tests](../../test/health.e2e-spec.ts) preserve liveness, prefix and CORS.

Mock replacement changes wiring without changing the use case. Deterministic tests
verify software contracts, not live provider behavior or medical safety. The next
phase is context and evaluated guardrails; it has not been implemented here.
