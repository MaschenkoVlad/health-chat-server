# Provider streaming, review and SSE

## Learning objective

Trace a real provider async iterator without confusing inference, delivery,
review or cancellation. The [wire contract](../api/chat-streaming.md) is the
frontend source of truth; no frontend repository was edited.

## Two different streams

Providers can emit text before inference finishes. A chunk can hold zero, one or
many tokens; tokens are model vocabulary units, not JavaScript characters or
network packets. Async iteration asks for one next item at a time. `for await`
pauses at each pending `next()`, allowing other requests to run.

Here the upstream stream stays private. `SendMessageUseCase.executeStream` uses the
same classify/generate/review decision pipeline as `execute`. Only generation
changes to `TextGenerationPort.stream`; classification/review stay non-streaming
structured requests to the same selected adapter/model. The port has application
`delta`, `complete`, and `blocked` chunks, not SDK response types. Its complete is
an internal provider completion signal, distinct from the public SSE complete.

[collectCandidate](../../src/modules/chat/application/review-buffer.ts) retains
nonempty fragments, bounds characters/UTF-8 bytes/event count, then joins once.
The assembled text is reviewed without trimming. On allow, `ReviewedDelivery`
returns the exact original chunks plus final answer/outcome; on rejection only a
server template survives. JSON retains its existing trimmed completion behavior.
There is one generation call, never regeneration to recreate chunks.

```mermaid
sequenceDiagram
  participant C as POST controller
  participant U as Shared application pipeline
  participant A as Selected provider adapter
  participant W as SSE writer
  C->>U: executeStream(body, signal)
  U->>A: decide(classification)
  A-->>U: validated decision data
  U->>A: stream(generation)
  loop Private bounded buffer
    A-->>U: next text chunk
  end
  A-->>U: confirmed completion
  U->>A: decide(review, assembled candidate)
  A-->>U: allow or safe replacement
  U-->>C: ReviewedDelivery
  C->>W: deliver
  W-->>C: start → approved deltas → complete
```

Early decisions skip normal generation/review. Failed review exposes no candidate.
Safety review cannot retract text already sent: buffering preserves Phase 4's
pre-delivery rule. First visible token latency includes classification + complete
generation + review. This phase teaches true provider streaming and transport
mechanisms but does not reduce that waiting time. Review remains probabilistic.

## Installed SDK mapping and official verification

Checked 2026-12-20 against installed declarations/source and official docs:
`@google/genai` **3.7.0**, `openai` **7.65.0**, Nest Express **11.2.12**,
Express **5.2.1**. No dependencies, model IDs, quotas or billing settings changed.

| Boundary             | Implemented mapping                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gemini               | `models.generateContentStream()` returns `Promise<AsyncGenerator<GenerateContentResponse>>`. Separate systemInstruction; history assistant → model; current user last. Read visible text parts, exclude thoughts/signatures. Require STOP and nonblank text. Prompt/policy blocks become internal blocked. MAX_TOKENS, unknown/missing finish, tools/non-text and duplicate terminal content fail closed. |
| Groq                 | `chat.completions.create({ stream: true })` through OpenAI SDK with fixed Groq base URL. Read `choices[0].delta.content`; require stop. Empty metadata/role chunks are not text. content_filter/refusal blocks discard the buffer; length/tool finishes and EOF without stop fail closed. Reasoning is never mapped.                                                                                      |
| Structured calls     | Existing Gemini responseMimeType/responseJsonSchema and Groq strict json_schema remain non-streaming. Runtime application parsers still validate exact decision shapes.                                                                                                                                                                                                                                   |
| Cancellation/retries | Gemini config.abortSignal, attempts: 1, automaticContinuation: false. Groq request signal, timeout, maxRetries: 0. SDK iterators are returned in finally and local signals aborted.                                                                                                                                                                                                                       |

[Gemini SDK stream reference](https://googleapis.github.io/js-genai/release_docs/classes/models.Models.html#generateContentStream)
and [configuration reference](https://googleapis.github.io/js-genai/release_docs/interfaces/types.GenerateContentConfig.html)
confirm the APIs. The installed SDK defaults automatic continuation to true; it is
explicitly disabled for text and decision calls to avoid hidden extra requests.
[Gemini 3.5 Flash-Lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite)
and [structured output docs](https://ai.google.dev/gemini-api/docs/structured-output)
provide model capabilities. The general text guide now also discusses newer APIs;
this phase keeps the installed generateContent integration.

[Groq text streaming](https://console.groq.com/docs/text-chat),
[API reference](https://console.groq.com/docs/api-reference#chat-create),
[GPT-OSS 20B model](https://console.groq.com/docs/model/openai/gpt-oss-20b)
and [structured output restrictions](https://console.groq.com/docs/structured-outputs)
were checked. Groq documents no streaming for structured outputs, so the two
structured calls are deliberately separate non-streaming operations.
The suggested `/docs/streaming` URL was unavailable; `text-chat` is the usable guide.
OpenAI SDK [stream docs](https://github.com/openai/openai-node#streaming-responses)
and installed `src/core/streaming.ts` confirm local stream cleanup.

[Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits) and
[Groq rate limits](https://console.groq.com/docs/rate-limits) remain account/model
constraints. No public listing proves account access, quota or free usage. HTTP
429 is sanitized without retries. No live-provider verification was performed.

## Lifetime, deadline and backpressure

[TurnDeadline](../../src/modules/chat/application/turn-deadline.ts) remembers one
monotonic expiry for the entire AI turn. Shared
[CallScope](../../src/modules/chat/application/call-scope.ts) owns an operation's
timer, forwarded cancellation and a race against stalled promises. Both use-case
and standalone adapter boundaries use it; their separate bounded timers remain.
Timeout is `TextGenerationError('timeout')`; parent abort is `TurnCancelledError`.
Disposal aborts local SDK work and removes listeners/timers. Cancelling a promise
race alone would not stop its losing operation.

[withProviderStream](../../src/modules/llm/adapters/provider-deadline.ts) starts
one scope before opening the stream and uses it for all next calls; receiving a
chunk never renews the timeout. It requests iterator.return after abort, including
late stream opening. Cleanup cannot wait forever for a broken/noncooperative
iterator. Its late rejection is handled without replacing the original outcome
or logging upstream data. JavaScript cannot forcibly terminate arbitrary promises;
SDK transport cooperation is needed for full release of their internal resources.

The application buffer also races next against abort and clears retained chunks.
Adapters pull one SDK event at a time, without a producer queue. In delivery,
[SseWriter](../../src/modules/chat/presentation/streaming/sse-writer.ts) stops when
`response.write` returns false and waits for drain (bounded to 5 seconds), close,
error or abort. Backpressure prevents piling more frames into a full Node socket.
It does not remove the deliberate bounded review buffer. No timers fake gradual
text delivery; many frames may arrive in one browser read.

[Nest library-specific response mode](https://docs.nestjs.com/controllers#library-specific-approach)
explains why the POST controller owns `@Res()` status/end calls. Application code
never imports Express. [Node response lifecycle](https://nodejs.org/api/http.html#class-httpserverresponse)
defines close, write/drain and flushHeaders; request close can merely mean the body
finished, so cancellation uses response close and writableFinished instead.

Gemini explicitly documents abort as client-only, with service work/charges still
possible. Groq's SDK transport abort likewise does not establish remote billing
cancellation. No retry/fallback masks uncertainty. Details, bounds, HTTP versus
in-stream errors and curl/Fetch examples are in the [contract](../api/chat-streaming.md).

## Verification and exercise

- [Provider iterator tests](../../src/modules/llm/adapters/provider-stream.spec.ts): native mapping, finishes, truncation, errors and iterator cancellation.
- [Application tests](../../src/modules/chat/application/use-cases/send-message-stream.spec.ts): delayed review, candidate discard, unchanged Phase 4 fixtures and turn deadline.
- [Writer tests](../../src/modules/chat/presentation/streaming/sse-writer.spec.ts): backpressure, terminal errors, disconnect and negotiation.
- [HTTP tests](../../test/chat-streaming.e2e-spec.ts): actual local POST framing, validation/status, cancellation in each AI stage and a simulated post-header write failure.

These deterministic tests validate code/protocol orchestration, not clinical
safety, browser/proxy behavior or real-provider reliability.

Exercise: trace one allowed synthetic request through controller → application
pipeline → adapter async iterator → review → SSE writer. Mark where each timeout
starts, where text is retained and when headers become committed. Change the fake
review to safety: expected output is start, one safe delta, complete(safety),
with no candidate fragment. No real API request is needed.
