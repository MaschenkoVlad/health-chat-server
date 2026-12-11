# Chat module

## Purpose and status

Implemented Phase 3: stateless text generation with a configured Groq/Gemini
catalog and explicit alias selection. Public routes and failure semantics are
canonical in [the chat API contract](../api/chat.md). This module owns no history,
authentication, streaming, classifier, persistence or tool execution.

## Contracts and flow

[ChatController](../../src/modules/chat/presentation/controllers/chat.controller.ts)
receives a strictly validated message and optional alias, then calls the plain
[SendMessageUseCase](../../src/modules/chat/application/use-cases/send-message.use-case.ts).
That use case resolves an enabled alias through
[ModelRegistryPort](../../src/modules/chat/application/ports/model-registry.port.ts),
passes unchanged server prompt v1 and separate user text to the selected
[TextGenerationPort](../../src/modules/chat/application/ports/text-generation.port.ts),
and returns `{ answer }`. An explicit provider block becomes the fixed
[server response](../../src/modules/chat/application/prompts/provider-block.response.ts).
Only one generator executes; failures propagate without fallback.

[ListModelsUseCase](../../src/modules/chat/application/use-cases/list-models.use-case.ts)
reads safe metadata from the same registry. Neither it nor health calls a provider.
The [composition module](../../src/modules/chat/chat.module.ts) owns concrete
construction, not the use cases. See [architecture and DI](../architecture/overview.md#di-binding).

## Boundaries and lifecycle

The message limit is applied after trimming; only omitted `modelId` chooses the
default. Null and disabled/unknown aliases fail before generation. Prompt, keys,
vendor IDs, URLs and budgets belong exclusively to the backend. No client roles
or history are accepted. The singleton registry and use cases retain dependencies,
not user messages. Catalog responses contain copied metadata only.

Provider policy signals do not establish medical correctness. The existing prompt
retains off-topic refusal, uncertainty, no diagnosis/prescription/dosage, and
urgent-care guidance, but there is no classifier or semantic output check.
The fixed block response preserves urgent-care guidance. Deadlines bound local
waiting; they do not guarantee cancellation of upstream computation. No logs store
raw content or SDK errors. Public deployment remains out of scope.

## Tests and learning

[Use-case tests](../../src/modules/chat/application/use-cases/send-message.use-case.spec.ts)
cover default/explicit routing, shared prompt separation, independent calls,
policy-block responses and no fallback. [Registry tests](../../src/modules/llm/configured-model-registry.spec.ts)
cover single-provider/default rules and invalid aliases. [HTTP tests](../../test/chat.e2e-spec.ts)
replace the registry with fake generators and verify real validation/status/error
behavior. [Bootstrap tests](../../test/bootstrap.e2e-spec.ts) construct actual
adapters without network calls. These are software tests, not a safety evaluation.

Run the [configured checks](../../README.md#checks). The
[multi-provider learning guide](../learning/multi-provider-llm.md) explains Adapter,
Strategy, registry/factory and the DI replacement exercise using these files.
