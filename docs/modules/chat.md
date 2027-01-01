# Chat module

## Purpose and status

Implemented Phase 5: bounded stateless multi-turn chat with classification and
pre-delivery review, real provider streaming, SSE and cancellation, preserving aliases and endpoints. Public limits,
examples, outcomes and errors live in the [canonical API contract](../api/chat.md).
The generation pipeline remains stateless. Phase 6 composes authentication and persistence around it in [ConversationsModule](../../src/modules/conversations/conversations.module.ts); no RAG or tools are introduced.

## Contracts and flow

[ChatController](../../src/modules/chat/presentation/controllers/chat.controller.ts)
accepts a strict [SendMessageDto](../../src/modules/chat/presentation/dto/send-message.dto.ts).
Nested DTOs validate entries; aggregate constraints validate full pairs and total
length; raw shape checks reject keys class-transformer would otherwise discard.

[SendMessageUseCase](../../src/modules/chat/application/use-cases/send-message.use-case.ts)
starts a turn deadline, resolves the alias, selects context, classifies, validates
the decision and applies risk-first policy. Only routine in-scope content proceeds
to generation and review. A candidate is returned only on validated `allow`.
Explicit blocks/negative decisions use localized server templates; failed checks
return errors. The use case retains messages only during the active turn and never retries or falls back.

[ModelRegistryPort](../../src/modules/chat/application/ports/model-registry.port.ts)
returns text and structured-decision capabilities plus server budgets. Both refer
to the same configured adapter/model. [ListModelsUseCase](../../src/modules/chat/application/use-cases/list-models.use-case.ts)
reads safe metadata from this registry without network I/O. The
[composition root](../../src/modules/chat/chat.module.ts) owns concrete SDK adapters;
application code owns no provider selection branches or transport details.

`execute` and `executeStream` share one private pipeline. JSON calls generate;
SSE calls stream and collects a bounded candidate before the same review. The
[application buffer](../../src/modules/chat/application/review-buffer.ts) preserves
original chunks. The [writer](../../src/modules/chat/presentation/streaming/sse-writer.ts)
owns framing, headers, backpressure and terminal events, while the shared `deliverChat` HTTP helper
owns Express response close/error listeners and error/status mapping.
See the [exact SSE contract](../api/chat-streaming.md) for negotiation, bounds,
latency, cancellation and error semantics. Application code stays HTTP-independent.

## Security and lifecycle

Inbound character limits differ from the conservative
[per-call context budget](../learning/context-management.md). Validate before
removing old pairs; never truncate policy/current input. Historical assistant text
is not verified memory. API clients cannot supply system roles, instructions,
schemas, endpoints, keys or budgets. Model switching is explicit and transfers
selected context to that provider.

No candidate, history, raw SDK error or secret is logged. All successful outcomes
are ≤8000 UTF-16 units. Classifier/reviewer malformed JSON is 502, unavailable
capability is 503, expired local deadline is 504. Provider safety blocks are 200
safety, never retryable failures. Cancellation releases local timers/listeners;
it cannot undo remote execution. [Safety limitations](../learning/guardrails.md)
remain explicit: mocks do not prove real detection, and review can be fooled.

## Tests and learning

- [Use case](../../src/modules/chat/application/use-cases/send-message.use-case.spec.ts): sequence, selection, decisions, no fallback/retry, candidate rejection and deadline.
- [Context](../../src/modules/chat/application/context/context-policy.spec.ts) and [decision policy](../../src/modules/chat/application/guardrails/decisions.spec.ts): pure deterministic behavior.
- [HTTP](../../test/chat.e2e-spec.ts): nested/aggregate/Unicode/body limits, catalog, all outcomes, sanitized errors and no content logging.
- [Groq](../../src/modules/llm/adapters/groq.adapter.spec.ts), [Gemini](../../src/modules/llm/adapters/gemini.adapter.spec.ts), [installed SDK wire tests](../../src/modules/llm/adapters/provider-wire.spec.ts): mapping, schemas, finishes, errors, abort and attempts.
- [Bootstrap](../../test/bootstrap.e2e-spec.ts), [health/CORS](../../test/health.e2e-spec.ts): real composition without external requests.

Run [configured checks](../../README.md#checks). Learn
[prompt separation](../learning/prompt-engineering.md),
[structured decisions](../learning/structured-outputs.md),
[context selection](../learning/context-management.md) and
[guardrail trade-offs/evaluation](../learning/guardrails.md).

Phase 5 tests and the request-tracing exercise are linked in the
[streaming guide](../learning/llm-streaming.md#verification-and-exercise).
