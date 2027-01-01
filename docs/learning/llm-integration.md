# LLM integration foundation

## Learning objective

Explain the original controller → use case → port → adapter boundary, how provider
errors are normalized and why the OpenAI package does not imply OpenAI inference.
Phase 4 builds on this boundary; the current flow includes context, classification
and output review.

## Boundary ownership

[TextGenerationPort](../../src/modules/chat/application/ports/text-generation.port.ts)
belongs to Chat's application layer. It accepts trusted system policy separately
from untrusted current input/history, plus deadline/cancellation. It returns only
completed text or an explicit policy block from `generate`; Phase 5 adds private
text/completion/block chunks from `stream`, buffered before review. SDK types, reasoning, tokens, keys and
transport responses do not cross that contract.

[GroqAdapter](../../src/modules/llm/adapters/groq.adapter.ts) implements it through
`openai` 7.65.0 at the fixed Groq-compatible endpoint. A structural SDK parameter
intersection types the documented Groq-only `include_reasoning` option; it is not
a generic SDK escape hatch. [GeminiAdapter](../../src/modules/llm/adapters/gemini.adapter.ts)
implements it through `@google/genai` 3.7.0. Each also implements the separate
[structured-decision port](structured-outputs.md). The existing registry selects
both together; no separate global generation token is required.

[SendMessageUseCase](../../src/modules/chat/application/use-cases/send-message.use-case.ts)
is plain TypeScript, constructed by a Nest factory. It knows the contracts, not
the adapters. The controller owns HTTP DTOs/status mapping; the use case owns
policy orchestration; the adapter owns external requests/completion semantics.
This is a pragmatic hexagonal boundary, without an interface for every class or
a speculative domain entity.

## Completion, errors and privacy

A provider response is not automatically a successful answer. Adapters validate
completed text and distinguish explicit policy blocks from malformed/truncated
output. They reconstruct [TextGenerationError](../../src/modules/chat/application/ports/text-generation.error.ts)
with stable categories only. No raw SDK message, cause, header, prompt or history
is retained in the normalized error. The controller and global filter emit the
[documented sanitized envelope](../api/chat.md#errors-and-completion-semantics).

Automatic retries are disabled; a response lost after generation may already
have consumed quota. A local timeout/abort cannot undo remote execution. Phase 4
adds a total turn deadline and pre-delivery review. A normal reply now costs up to
three calls, with no fallback, hidden second generation or persistence. SDK logs
are disabled where supported, and candidate/message content is not logged.

## Example and common mistakes

For a synthetic moisturizer question, the controller validates a DTO, the use
case resolves the public alias and selects context, and the chosen adapter
classifies. A routine in-scope decision permits text generation; the same adapter
reviews the candidate. Only an allowed candidate is returned. See the
[decision diagram](guardrails.md#pipeline-and-policy).

Do not expose a vendor response as the public DTO, place untrusted text into system
policy, treat client assistant history as verified memory, catch errors and return
an unreviewed candidate, or retry uncertain provider work automatically. Configured
models/free-tier limits must not be assumed to be available to every account.

## Self-check and references

Use the [fake-provider exercise](multi-provider-llm.md#self-check-replace-gemini-with-a-fake)
to replace the outbound implementation while preserving HTTP behavior. Explain
which layer should translate a 429 and which layer should decide whether an urgent
request takes priority over topic refusal.

- [Nest validation](https://docs.nestjs.com/techniques/validation), [custom providers](https://docs.nestjs.com/fundamentals/custom-providers).
- [OpenAI SDK v7.65.0 client](https://github.com/openai/openai-node/blob/v7.65.0/src/client.ts), used for Groq only.
- [Provider/version verification](multi-provider-llm.md), [prompt engineering](prompt-engineering.md), [guardrails](guardrails.md).
