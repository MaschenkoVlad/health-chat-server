# Architecture overview

## Implemented phases 6 and 8D

One NestJS/Express process is a modular monolith. [AppModule](../../src/app.module.ts)
always loads Health, Chat, Auth and Conversations. Health owns liveness. Chat owns
stateless generation, context selection, decision policy, templates and provider
ports. Auth owns accounts and session lifecycle; Conversations owns saved history
and wraps generation in authorized snapshot/commit operations. Both use Prisma
adapters and one PostgreSQL pool through DatabaseModule.

LLM infrastructure owns Groq/Gemini SDK requests, native role/schema mapping,
completion signals and sanitized upstream errors. The separate frontend uses the
[guest/shared chat](../api/chat.md), [auth](../api/auth.md) and
[private conversation](../api/conversations.md) contracts; its repository is unchanged.

Guest dialogue is transient and never stored in PostgreSQL. Authenticated history
is persisted with ownership checks. No separate memory service, tool execution,
agent loop or RAG is implemented. Plain TypeScript policies/use cases depend on
application-owned ports, without importing NestJS, HTTP, Prisma, provider SDKs or
concrete adapters. No separate domain model is needed for the current orchestration.

| Boundary                  | Source and responsibility                                                                                                                                                                                                                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bootstrap/configuration   | [main.ts](../../src/main.ts), [environment.ts](../../src/config/environment.ts): loopback, validated model allowlist and bounded settings                                                                                                                |
| HTTP                      | [configure-app.ts](../../src/configure-app.ts), [controller](../../src/modules/chat/presentation/controllers/chat.controller.ts), [DTOs](../../src/modules/chat/presentation/dto/send-message.dto.ts): 192 KiB parser, exact shapes, CORS, error mapping |
| Application orchestration | [SendMessageUseCase](../../src/modules/chat/application/use-cases/send-message.use-case.ts): classify, route, generate, review                                                                                                                           |
| Pure context/policy       | [Context policy](../../src/modules/chat/application/context/context-policy.ts), [decisions](../../src/modules/chat/application/guardrails/decisions.ts): budgets, exact parsing and risk precedence                                                      |
| Outbound contracts        | [Text port](../../src/modules/chat/application/ports/text-generation.port.ts), [decision port](../../src/modules/chat/application/ports/structured-decision.port.ts): SDK-independent calls                                                              |
| Selection                 | [Registry port](../../src/modules/chat/application/ports/model-registry.port.ts), [configured registry](../../src/modules/llm/configured-model-registry.ts): stable aliases, one source for catalog and lookup                                           |
| Infrastructure            | [Groq](../../src/modules/llm/adapters/groq.adapter.ts), [Gemini](../../src/modules/llm/adapters/gemini.adapter.ts), [wire schemas](../../src/modules/llm/adapters/decision-schemas.ts)                                                                   |
| Lifetime                  | [Turn deadline](../../src/modules/chat/application/turn-deadline.ts), [provider deadline](../../src/modules/llm/adapters/provider-deadline.ts): remaining time, abort, cleanup                                                                           |
| Accounts and sessions     | [AuthModule](../../src/modules/auth/auth.module.ts), [AuthService](../../src/modules/auth/application/auth.service.ts): credential/token/identity ports, browser and bearer guards                                                                       |
| Saved conversations       | [ConversationsModule](../../src/modules/conversations/conversations.module.ts), [private use case](../../src/modules/conversations/application/send-private-message.use-case.ts): owner-scoped history and commit before delivery                        |
| Database                  | [DatabaseModule](../../src/infrastructure/database/database.module.ts), [DatabaseService](../../src/infrastructure/database/database.service.ts): shared lazy Prisma/PostgreSQL pool; adapters implement application ports                               |

## Data flow and dependency direction

### Viewing these diagrams in an editor

The fenced `mermaid` blocks below are diagram source, stored alongside the code.
They are maintained manually; they are not automatically generated from TypeScript.
In VS Code, open this Markdown file, open the Command Palette and run
**Markdown: Open Preview to the Side**. On macOS the shortcut is **Cmd+K, then V**;
**Cmd+Shift+V** opens a preview in the current editor group. These commands act on
the open `.md` file, not a `.ts` file.

VS Code has built-in Mermaid preview support since 1.121; no additional extension
is required on those versions. Older versions or editor forks may need their own
Mermaid-capable Markdown preview. A Prisma ERD extension visualizes database
relationships from `.prisma` files; it does not render these request-flow diagrams.
See [VS Code Markdown preview](https://code.visualstudio.com/docs/languages/markdown#markdown-preview)
and [built-in Mermaid support](https://code.visualstudio.com/updates/v1_121).

Read these views in order:

1. The overview below shows which responsibilities are connected.
2. [One request: actual callers](#one-request-actual-callers) shows execution order.
3. [Context selection](../learning/context-management.md#selection-flow) shows the local budget loop.
4. [Guardrail decisions](../learning/guardrails.md#pipeline-and-policy) shows early exits.

The diagrams below focus on the shared generation pipeline and the guest HTTP
entry point. The [account and persistence boundary](#account-and-persistence-boundary-phase-6)
describes how private requests add authentication, canonical history and storage.

```mermaid
flowchart LR
  HTTP[Controller / DTO] --> UseCase[SendMessageUseCase]
  UseCase --> Context[Pure context + policy]
  UseCase --> Registry[ModelRegistryPort]
  Registry --> Selected[Selected model capabilities]
  Selected --> Text[TextGenerationPort]
  Selected --> Decision[StructuredDecisionPort]
  Text --> Adapter[One configured adapter]
  Decision --> Adapter
  Adapter --> SDK[Groq or Gemini SDK]
  Catalog[GET models / ListModelsUseCase] --> Registry
```

This shows runtime flow; source imports point inward. The use case sees selected
capabilities, not a provider switch. The adapter implements both narrow ports.
Classifier and review semantics belong to the application; provider wire schemas
remain outside it. The [decision-flow diagram](../learning/guardrails.md#pipeline-and-policy)
shows early safety decisions and error exits.

### One request: actual callers

This sequence shows the guest JSON path. SSE shares the same generation pipeline;
its generation uses `stream` and bounded accumulation. The reviewed delivery then
passes to the presentation writer. See the [SSE sequence](../learning/llm-streaming.md#two-different-streams).
The JSON sequence follows
[SendMessageUseCase.execute](../../src/modules/chat/application/use-cases/send-message.use-case.ts).
Private requests call `executeReviewed` with authorized stored history, then
commit the pair before JSON or SSE delivery.
`selected.generator` and `selected.decisions` refer to the same configured adapter
instance. They name two capabilities, not two different providers. Registry lookup,
context selection, JSON parsing and template selection make no LLM calls.

```mermaid
sequenceDiagram
  autonumber
  participant H as HTTP / ChatController
  participant U as SendMessageUseCase
  participant R as Model registry
  participant C as Context policy
  participant D as TurnDeadline
  participant A as Selected adapter
  participant P as Provider SDK / API

  Note over H: JSON parser and DTO validation run before the handler
  H->>U: execute(message, modelId, history)
  U->>D: new TurnDeadline(turnTimeoutMs)
  U->>R: resolve(modelId)
  R-->>U: generator, decisions, timeoutMs, maxOutputTokens
  U->>C: selectContext(message, history, policy, output allowance)
  C->>C: estimateCalls for each candidate history
  C-->>U: newest complete pairs that fit all three calls

  U->>D: run(perCallTimeout, classification callback)
  D->>A: decide(classification, policy, serialized data)
  A->>A: complete with classification schema
  A->>P: structured request under withProviderDeadline
  P-->>A: completion or explicit block
  A-->>D: normalized result
  D-->>U: normalized result
  U->>U: Unless blocked, parseInputDecision then routeDecision

  alt Early block, refusal, clarification or safety
    U->>U: safeReply chooses a localized server template
  else Routine in-scope question
    U->>D: run(perCallTimeout, generation callback)
    D->>A: generate(policy, current message, selected history)
    A->>A: complete with native dialogue roles
    A->>P: text request under withProviderDeadline
    P-->>A: completion or explicit block
    A-->>D: normalized result
    D-->>U: normalized result
    alt Generation is explicitly blocked
      U->>U: safeReply(safety)
    else Completed nonblank, NUL-free candidate within the length limit
      U->>D: run(perCallTimeout, review callback)
      D->>A: decide(review, policy, data including candidate)
      A->>A: complete with review schema
      A->>P: structured request under withProviderDeadline
      P-->>A: completion or explicit block
      A-->>D: normalized result
      D-->>U: normalized result
      U->>U: parseReviewDecision, unless explicitly blocked
      U->>U: return candidate only on allow, otherwise safeReply
    end
  end
  U-->>H: answer and outcome
  Note over H: Handler returns HTTP 200 for these successful decisions
```

Failure paths are shortened here for readability. Invalid input/model/context
stops before provider calls. Invalid provider output, a failed structured parse,
or a timed-out call throws a sanitized application error; the HTTP boundary maps
it to the [documented status](../api/chat.md#errors-and-completion-semantics).
In particular, invalid generation does not enter the review branch and a failed
review does not deliver the candidate.

## DI binding

`MODEL_REGISTRY` is the single runtime Symbol for the erased registry interface.
[ChatModule](../../src/modules/chat/chat.module.ts) constructs enabled adapters once,
binds the same instance as `generator` and `decisions` for each alias, and provides
validated time/output limits with that entry. It injects registry plus plain
policy settings into `SendMessageUseCase`, and the same registry into
`ListModelsUseCase`. There is no competing provider resolver or second-model
substitution. Both approved models already support the required capabilities.

The factory constructs; the registry looks up; adapters translate; each chosen
capability is an interchangeable strategy; Nest supplies dependencies. ChatModule
exports `SendMessageUseCase` so ConversationsModule can reuse the reviewed
generation pipeline. Its registry and adapters stay internal. No circular modules,
service locator or inbound interface is needed. Tests override `MODEL_REGISTRY` with
[fake capabilities](../../test/fixtures/fake-model.ts). Composition tests instantiate
the actual configured adapters without inference.

`@Injectable()` and `useFactory` are two ways to help Nest construct a provider;
they are not different ways for a controller to call a method. In this project,
`provide: SendMessageUseCase` is the lookup key, `inject` lists the factory's
dependencies in parameter order, and `useFactory` returns the constructed object.
The controller still receives it through ordinary constructor injection.

```mermaid
flowchart TD
  Config["ConfigService: validated settings"] --> RegistryFactory["Registry factory in ChatModule"]
  RegistryFactory --> Registry["MODEL_REGISTRY: adapters plus catalog metadata"]
  Registry --> UseCaseFactory["SendMessageUseCase factory"]
  Config --> UseCaseFactory
  UseCaseFactory --> UseCase["new SendMessageUseCase(registry, plain policy)"]
  UseCase --> Controller["ChatController constructor receives the instance"]
```

This happens during application construction, not for every message under the
current singleton scope. `SendMessageUseCase` stays a plain class: no Nest import,
configuration service or injection decorator is needed inside application logic.
Tests can construct it directly with fake ports. A conventional `@Injectable()`
service would also work, but would put Nest dependencies into that class; this
repository explicitly prefers factories for the application layer. See
[Nest factory providers](https://docs.nestjs.com/fundamentals/custom-providers#factory-providers-usefactory).

## Lifecycle and ownership

Startup validates environment → constructs modules/SDK clients → configures HTTP
→ listens on loopback. All four provider settings absent disables that provider;
partial/unapproved configuration fails before listening. At least one is required.
Health/catalog never probe quota or availability. ConfigService cannot fall back
to later unvalidated process environment values.

Database/auth configuration is required at startup. The Prisma pool is lazy;
health, catalog and guest generation do not query PostgreSQL. Account and private
conversation routes use it to check sessions and read/write authorized records.

Each generation holds input, selected pairs and candidate transiently. Guest
history is not persisted; PostgreSQL holds account records, session credentials
as digests and complete approved private turns. The shared pipeline retains no
dialogue between requests. BrowserAuthGuard also holds bounded per-IP rate-limit
windows in memory. No raw conversation content or credentials are logged.
History and candidate are untrusted data. Output is buffered until review permits
delivery; private turns additionally commit before delivery. Server templates
replace unsafe/rejected text. SDK and
parser failures are rebuilt without sensitive payloads. Deadlines bound local
waiting, not provider-side computation or billing. Response disconnect propagates
AbortSignal through every stage, including provider iteration. The shared CallScope
implements bounded waits; the turn deadline still owns overall elapsed time.

The [ADR](../adr/003-stateless-guardrail-pipeline.md) records why separate capabilities
and pre-delivery review were chosen. [Chat module](../modules/chat.md) and
[learning guides](../learning/guardrails.md) link tests and safety limitations.

## Reviewed streaming boundary

`TextGenerationPort` adds stream alongside generate; the same MODEL_REGISTRY
binding supplies both. Provider chunks remain private application data until the
existing structured review passes. The shared `deliverChat` helper negotiates
Accept and owns Express response lifecycle. Guest routes call
`execute`/`executeStream`; private routes use `executeReviewed` through the private
use case and commit before returning its delivery. SseWriter starts headers
only after that callback resolves, so provider/storage failures preserve ordinary JSON
status codes. Output delivery is bounded and waits for socket drain. There is no
SDK/Express dependency in the use case. See the [decision](../adr/004-reviewed-provider-streaming.md),
[contract](../api/chat-streaming.md) and [learning guide](../learning/llm-streaming.md).

## Account and persistence boundary (Phase 6)

`AuthModule` wires identity, credential and token ports; `ConversationsModule`
wires owner-scoped persistence and `SendPrivateMessageUseCase`. Both share one
`DatabaseModule` pool, with no core import of Prisma or HTTP. The private use case
runs snapshot → existing generation/review → atomic commit → shared delivery.
Guest generation never calls storage. A bearer guard supplies verified identity;
all persistence predicates enforce that identity again.

The [accounts guide](../learning/accounts-persistence.md) explains the ER model,
constraints, pooling, transaction boundaries and race timelines. The canonical
[auth](../api/auth.md) and [conversation](../api/conversations.md) contracts define
cookies, CORS, pagination, revision conflicts and reconciliation. See
[ADR-005](../adr/005-account-sessions-and-atomic-turns.md) for the trade-offs.

Phase 8D adds [replay-safe metadata operations](../api/conversations.md#replay-safe-metadata-operations)
to the same persistence port. The authenticated request takes a short session
lock, claims an account-scoped operation ID and commits its receipt and change
together. A replay can return the historical result after deletion. See
[ADR-006](../adr/006-conversation-operation-receipts.md) for the transaction order,
concurrency and retention costs.
