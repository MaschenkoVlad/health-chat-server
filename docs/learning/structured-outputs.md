# Structured outputs

## Learning objective

Distinguish syntactically valid JSON, schema-constrained generation and application
runtime validation. Trace a model-produced decision without trusting its TypeScript
type or asking the model for private reasoning.

## Three different boundaries

JSON mode asks for valid JSON; `{ "topic": "banana" }` is valid JSON and still an
invalid classification. Schema-constrained output restricts structure/values using
provider decoding. Application validation independently checks semantics and exact
keys after parsing. A schema-valid decision can still be semantically wrong.

The dedicated [StructuredDecisionPort](../../src/modules/chat/application/ports/structured-decision.port.ts)
is owned by Chat and returns complete JSON text or an explicit block. It accepts
an operation name (`classification` or `review`), trusted prompt, serialized data,
server output allowance and cancellation/deadline options. It does not expose SDK
types, wire schemas, model URLs or tool capability. `MODEL_REGISTRY` resolves it
alongside the existing text port; both are the **same adapter and model** in
[composition](../../src/modules/chat/chat.module.ts). No secondary structured
model, duplicate selection path or cross-provider fallback exists.

## Exact schemas and parsing

The non-streaming path has two public operations and one private implementation.
Phase 5 additionally provides `stream` for text generation; structured decisions
remain non-streaming (including Groq, whose structured mode does not support
streaming). See [provider streaming](llm-streaming.md).

| Method              | Responsibility                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| `generate(request)` | Prepare native dialogue roles for a normal text answer and select the configured generation output allowance |
| `decide(request)`   | Prepare serialized untrusted data, select the classification/review schema and structured output allowance   |
| `complete(...)`     | Make one SDK request with the prepared arguments; enforce timeout and normalize finish/block/error signals   |

`generate` is not just an alias: it prepares a different request from `decide`.
Sharing `complete` avoids duplicating provider transport handling. It is private
to each adapter; Groq and Gemini have separate implementations because their SDK
arguments and response formats differ. Only the public application ports are
visible to `SendMessageUseCase`. Each `generate`/`decide` invocation calls `complete`
once and makes at most one upstream attempt; the wrapper adds no extra LLM call.

The [wire schemas](../../src/modules/llm/adapters/decision-schemas.ts) use only object,
string, enum, properties, required and `additionalProperties: false`. Vocabulary
comes from the [application decisions](../../src/modules/chat/application/guardrails/decisions.ts).
The classifier object has exactly these values:

```json
{
  "type": "object",
  "properties": {
    "topic": {
      "type": "string",
      "enum": ["in_scope", "out_of_scope", "mixed", "unclear"]
    },
    "risk": {
      "type": "string",
      "enum": ["routine", "urgent", "unsafe_medical", "unclear"]
    },
    "language": { "type": "string", "enum": ["en", "ru", "other"] }
  },
  "required": ["topic", "risk", "language"],
  "additionalProperties": false
}
```

Review is an object containing only required `decision`, a string enum of `allow`,
`refusal`, `safety`, also with no additional properties. No reasoning/confidence
field is requested or accepted. These are server contracts, never client DTOs.

`parseInputDecision` and `parseReviewDecision` perform `JSON.parse` into `unknown`,
check an object with the exact own keys, then validate each enum without coercion.
Plain TypeScript checks suffice for these two small fixed shapes; no dependency
was added. Existing class-validator/class-transformer handle the HTTP DTOs. If
schemas later become richer, reevaluate the project's planned Zod boundary.
Unknown values, extra fields, null, arrays, prose and code fences fail as 502.
There is no regex extraction, repair call, default `allow`, or retry. The tiny
schemas do not establish a need for a generic structured-generation framework.

## Verified provider mapping

Installed versions: `openai` 7.65.0 and `@google/genai` 3.7.0; documentation and local
declarations inspected 2026-12-15. No packages were added/upgraded.

| Provider/model                 | Request mode                                                                            | Notes                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Groq `openai/gpt-oss-20b`      | `response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }` | Model explicitly supports strict mode; all fields required and closed objects |
| Gemini `gemini-3.5-flash-lite` | `config.responseMimeType: 'application/json'` plus `responseJsonSchema`                 | Supported JSON Schema subset; do not set `responseSchema` simultaneously      |

Both configured models support text and structured operations. The allowlist
rejects every other model before listening, so an unverified capability cannot be
silently enabled. Native schema mode is used for both; **JSON-only mode is not a
fallback in this implementation**. A future account/model/API capability failure
remains a sanitized error, not a bypass. Published capabilities do not prove this
account's permissions, quota or availability.

Structured output defaults to 2048 tokens (configurable 1024..4096), despite tiny
visible JSON, because GPT-OSS low reasoning and Gemini minimal thinking may consume
budget. Low/minimal does not mean zero thinking. Groq excludes reasoning with
`include_reasoning: false`; Gemini sets `includeThoughts: false` and discards any
thought parts. `length`/`MAX_TOKENS` is 502, not partial JSON success. Visible
structured output must be nonblank and ≤4096 UTF-16 units before parsing.

[Adapter tests](../../src/modules/llm/adapters/groq.adapter.spec.ts) and
[Gemini tests](../../src/modules/llm/adapters/gemini.adapter.spec.ts) mock SDK results;
[wire tests](../../src/modules/llm/adapters/provider-wire.spec.ts) use the installed
SDKs with in-memory fetch to check serialization and one HTTP attempt on 429.
They do not prove provider acceptance or behavioral quality in a real account.

## Common mistakes and self-check

Do not cast a provider string directly to `InputDecision`, confuse JSON validity
with correct policy, or treat a parser exception as `routine`. Do not add a client
schema/budget field: the server owns both. An explicit provider block is a normal
safety decision; it is not malformed JSON or a reason to retry.

Exercise: inject `{"decision":"allow","extra":true}` from a fake reviewer.
Expect 502 and no candidate in the HTTP body. Then inject `{"decision":"refusal"}`:
expect 200 with the server refusal template, still no candidate.

## References

- [Groq structured outputs](https://console.groq.com/docs/structured-outputs): supported modes/models and strict schema requirements.
- [Gemini structured outputs](https://ai.google.dev/gemini-api/docs/structured-output) and [generateContent API](https://aistudio.google.com/api-reference/generate-content/generate-content).
- [OpenAI SDK v7.65.0 types](https://github.com/openai/openai-node/tree/v7.65.0/src/resources/chat/completions), used only for Groq compatibility.
- Installed `node_modules/@google/genai/dist/genai.d.ts`: `GenerateContentConfig.responseJsonSchema`, `HttpRetryOptions`, `abortSignal`.
- [Decision policy](guardrails.md), [prompt separation](prompt-engineering.md).
