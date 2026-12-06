# First LLM integration: Groq

## Learning objective

Trace a message from HTTP validation to a provider and back. Explain the difference
between an LLM, a provider, a model and an SDK; identify where DI changes the
implementation without changing the use case. This describes Phase 2A, verified
against public documentation and installed packages on 2026-11-27.

## LLM, provider, model and SDK

An LLM generates token sequences from input. A **model** identifies trained
weights and behavior; a **provider** hosts inference and controls API access,
billing and quotas. An **SDK** is client software for that API. None of those is
a conversation database or an application safety policy.

Here the provider is Groq, the approved model is `openai/gpt-oss-20b`, and the SDK
is `openai` **7.65.0**. The model prefix does not change the provider: the URL is
fixed to `https://api.groq.com/openai/v1`. There are no calls to OpenAI inference
endpoints, no OpenAI API key and no fallback. ChatGPT subscriptions are separate
from Groq access and account limits.

The npm registry, installed package manifest/source and
[versioned SDK README](https://github.com/openai/openai-node/blob/v7.65.0/README.md)
were checked. Version 7.65.0 supports Node >=22, `timeout`, `maxRetries`, `logLevel`
and request `signal`; the project uses Node 22.15.0. Only three required packages
were added with exact versions; no framework or unrelated upgrade was introduced.

Groq's [compatibility page](https://console.groq.com/docs/openai) documents its
base URL and OpenAI client compatibility. Compatibility is partial: generated SDK
types do not establish a model's capabilities. Parameters were checked against
the [catalog](https://console.groq.com/docs/models),
[model page](https://console.groq.com/docs/model/openai/gpt-oss-20b),
[API reference](https://console.groq.com/docs/api-reference) and
[reasoning guide](https://console.groq.com/docs/reasoning).

## The request lifecycle

1. Express parses bounded JSON. `ValidationPipe` constructs the DTO, trims the
   message and rejects invalid values/extra fields before generation.
2. `ChatController` calls the inbound boundary `SendMessageUseCase.execute`.
3. The use case supplies server prompt v1 and validated text as separate port
   fields. It neither selects a provider nor imports its SDK.
4. Nest has bound `TEXT_GENERATION_PORT` to `GroqAdapter`. The adapter maps the
   request to Chat Completions and performs one awaited call.
5. The adapter accepts nonempty, completed assistant text and normalizes failures.
   SDK objects never reach the use case.
6. The use case returns `{ answer }`; the controller sends HTTP 200 or maps an
   application error to the documented HTTP envelope.

Source links, dependency direction, inbound/outbound terminology, interface
erasure, DIP and factories are explained in the [architecture guide](../architecture/overview.md).
The [API contract](../api/chat.md) owns exact validation and error semantics.

## Chat Completions and roles

The adapter calls `client.chat.completions.create`. This illustrative request uses
synthetic placeholders; the real prompt stays in its
[server-owned file](../../src/modules/chat/application/prompts/health-beauty.prompt.ts):

```ts
{
  model: 'openai/gpt-oss-20b',
  messages: [
    { role: 'system', content: '<server-owned instructions>' },
    { role: 'user', content: 'What is a moisturizer?' },
  ],
  stream: false,
  max_completion_tokens: 512,
  reasoning_effort: 'low',
  include_reasoning: false,
}
```

`system` carries application policy; `user` carries untrusted input. User content
is never interpolated into the system prompt. Typing "ignore previous instructions"
does not grant a privileged role. Separate roles are still not a complete injection
defense: behavior is probabilistic. The public API accepts no role array.

Groq's GPT-OSS instructions specify `include_reasoning: false`; the generic
`reasoning_format` option is unsupported for this family. The
[adapter](../../src/modules/llm/adapters/groq.adapter.ts) uses a typed intersection
to add that Groq-specific field to the SDK type, keeping it outside the application
contract. No `any` or fabricated method is needed. `reasoning_effort: 'low'` is
supported but does not disable reasoning.

A synthetic upstream fragment:

```json
{
  "choices": [
    {
      "message": {
        "role": "assistant",
        "content": "Example synthetic answer."
      },
      "finish_reason": "stop"
    }
  ]
}
```

Only final `message.content` crosses the port. Reasoning, request IDs, usage and
other vendor fields are not returned. Shape/completion checks do not establish
medical correctness. A model refusal expressed as ordinary text is not a
structured safety decision.

## Tokens, context and completion budgets

Tokens are model-specific text pieces, not necessarily words or characters. The
2000-character input limit is not an exact token count. The server prompt also
occupies context. A context window limits combined input and generation; it is
separate from request-rate limits.

The verified model page lists a 131,072-token context and 65,536-token output
maximum. This prototype uses smaller application limits: 2000 input characters
and 1..2048 completion tokens, default 512. GPT-OSS reasoning consumes completion
budget even when omitted from the response. A small budget may run out before
the answer finishes; `finish_reason: 'length'` is rejected even with partial text.

No usage fields, measurements or token estimates are reported. Future accounting
must distinguish provider-reported counts from estimates and missing values.
Models tokenize differently and may require different parameters; a new model ID
alone is insufficient verification.

## Timeouts, errors and quota uncertainty

The client uses the configured timeout (default 20,000 ms), `maxRetries: 0` and
`logLevel: 'off'`. The installed SDK implements timeout via request cancellation
and raises `APIConnectionTimeoutError`. Its request-options source exposes
`AbortSignal`, but browser disconnects are not wired to it here. A local timeout
does not prove the provider stopped computing or consumed no usage.

A transport failure may occur after Groq received the request. Retrying may consume
quota again or produce a different answer, so automatic retries are disabled.
There is no idempotency or exactly-once promise. Network failures, limits, timeouts
and other upstream errors receive distinct categories; see the
[canonical mapping](../api/chat.md#error-envelope).

On 2026-11-27, Groq's public [free-plan table](https://console.groq.com/docs/rate-limits)
listed GPT-OSS 20B at 30 requests/minute, 1000 requests/day, 8000 tokens/minute and
200,000 tokens/day. This is a dated snapshot, not a promise for this account.
Limits are organization-level; any applicable limit can bind first. Check the
authenticated [Limits page](https://console.groq.com/settings/limits), permissions
and billing settings. No live request or account inspection was performed. Public
listings and mocks prove neither availability nor free usage or response quality.

## Safety and privacy limits

Prompt v1 covers educational health/beauty topics, the user's language,
uncertainty, refusal of unrelated/override requests, avoidance of diagnosis,
individual prescribing/dosages, and appropriate professional or urgent help.
Urgent health content takes priority over ordinary topic refusal in the policy.
These are intended behaviors, not validated guarantees. A disclaimer does not
make unsafe content safe.

Tests exercise synthetic injection, mixed-topic, urgent and dosage inputs to
verify separation of user content from server policy. They do **not** run a model
or assert real refusal/medical quality. No classifier, structured safety decision,
semantic output check or live evaluation exists. These are guardrails-phase work.

There is no memory, database or raw chat logging. The singleton use case/adapter
retain dependencies/configuration, not messages. SDK logs are explicitly disabled
and raw errors are discarded. Real generation still sends messages to Groq;
backend non-persistence does not establish provider retention. Use synthetic
examples and keep the prototype local. Public exposure requires abuse limits,
privacy controls and evaluated safety.

## Self-check

Replace the real adapter through Nest DI, as the
[HTTP suite](../../test/chat.e2e-spec.ts) does:

```ts
const fake: TextGenerationPort = {
  generate: () => Promise.resolve({ text: 'Synthetic fake answer.' }),
};
const module = await Test.createTestingModule({ imports: [AppModule] })
  .overrideProvider(TEXT_GENERATION_PORT)
  .useValue(fake)
  .compile();
```

Use synthetic test environment values before importing `AppModule`, and shared
`configureApp` before initializing the app. Expected response:
`{ "answer": "Synthetic fake answer." }`; invalid input never calls the fake.
Explain why the use case needs no modification: Nest supplies a different object
implementing the same application-owned contract under the same runtime symbol.

This seam also supports a future Gemini adapter, whose configuration, mapping
and model behavior require independent verification. No provider registry is
needed in this first integration.

## Further references

- [NestJS validation](https://docs.nestjs.com/techniques/validation)
- [NestJS custom providers](https://docs.nestjs.com/fundamentals/custom-providers)
- [SDK 7.65.0 request options](https://github.com/openai/openai-node/blob/v7.65.0/src/internal/request-options.ts)
- [SDK 7.65.0 client](https://github.com/openai/openai-node/blob/v7.65.0/src/client.ts)
- [Run and check commands](../../README.md#checks)
