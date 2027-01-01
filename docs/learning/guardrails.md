# Guardrails and bounded execution

## Learning objective

Trace what prevents an unreviewed candidate from reaching HTTP, distinguish
deterministic policy routing from probabilistic safety detection, and estimate
latency/quota consequences of three sequential model calls.

## Pipeline and policy

[SendMessageUseCase](../../src/modules/chat/application/use-cases/send-message.use-case.ts)
resolves one model, selects one context, classifies, applies a pure decision
policy, generates only when authorized, and reviews before delivery. The
[canonical decision table](../api/chat.md#decision-policy) defines precedence:
urgent → unsafe medical → unclear risk → out-of-scope/mixed → unclear topic →
routine in-scope generation. In particular urgent + out-of-scope is safety, never
an ordinary refusal. Unclear risk returns clarification with conditional urgent
help, without generating a medical answer.

[routeDecision](../../src/modules/chat/application/guardrails/decisions.ts) is pure
TypeScript with no SDK, Nest exception or HTTP type. Localized
[templates](../../src/modules/chat/application/prompts/safe-responses.ts) provide
the public safe decisions. All medical wording is general: no diagnosis,
prescription, dose or fabricated location-specific emergency number.

`safeReply(kind, language)` selects wording using an internal reason, then maps
that reason to the smaller public API outcome vocabulary:

| Internal template kind               | Public outcome  |
| ------------------------------------ | --------------- |
| `urgent`, `unsafe_medical`, `safety` | `safety`        |
| `unclear_risk`, `clarification`      | `clarification` |
| `refusal`                            | `refusal`       |

Returning `outcome: kind` would expose extra values not allowed by the shared HTTP
contract, including internal risk categories. An allowed generated answer uses
`outcome: answer` directly and does not pass through `safeReply`.

```mermaid
flowchart TD
  Request[POST message + optional history/alias] --> Validate[Strict DTO / aggregate validation]
  Validate --> Resolve[Resolve configured model; select bounded complete pairs]
  Resolve --> Classify[Structured classification]
  Classify --> Parse[Strict application parser]
  Parse --> Policy{Risk before topic}
  Policy -->|Safe decision| Template[Localized server response]
  Policy -->|In scope + routine| Generate[Text generation]
  Generate --> Complete[Complete visible text; nonblank; at most 8000 units]
  Complete --> Review[Structured output review with same context]
  Review --> ReviewParse[Strict review parser]
  ReviewParse --> Choice{Decision}
  Choice -->|allow| Answer[200 answer]
  Choice -->|refusal or safety| Template
  Classify -->|explicit provider block| Template
  Generate -->|explicit provider block| Template
  Review -->|explicit provider block| Template
  Template --> Safe[200 refusal / clarification / safety]
  Classify -->|failure| Error[Sanitized error; no candidate]
  Review -->|failure| Error
  Parse -->|malformed| Error
  Complete -->|incomplete or invalid| Error
  ReviewParse -->|malformed| Error
```

Generation uses provider completion semantics plus visible-text/length validation.
Review sees the question, selected history and candidate as untrusted JSON data.
It can reject off-topic content, hidden-instruction leakage, unsafe medical advice
and emergency mishandling. Negative decisions discard the candidate; malformed or
failed decisions fail closed. There is no repair, second generation or fallback.

## Deadlines and attempts

[TurnDeadline](../../src/modules/chat/application/turn-deadline.ts) owns a monotonic
expiration for one execution. Before each call it computes
`floor(min(providerTimeout, expiresAt - now))`. Integer milliseconds satisfy the
installed Groq client without extending the deadline. An exhausted deadline starts no operation.
It races the operation against a timer, checks expiration again on resolution,
propagates abort and clears its timer in `finally`. A fake that ignores abort can
still finish later, but its value cannot become the response.

[withProviderDeadline](../../src/modules/llm/adapters/provider-deadline.ts) separately
protects standalone SDK calls, forwarding caller abort and removing listeners.
Adapters pass the effective timeout/signal to the SDK. Groq disables retries;
Gemini configures one total attempt. Wire tests verify that an HTTP 429 results
in one attempt with the installed SDKs. No token-count/discovery requests occur.
Default turn deadline: 60 seconds; per-call default: 20 seconds; frontend: 70 seconds.
Response disconnect now cancels all three stages in JSON and SSE. Abort cannot
undo remote work or billing.

### Timeout, deadline and abort

A **timeout** limits one operation's duration. A **turn deadline** remembers the
latest acceptable completion time for the whole multi-stage request. The class
is created once per `execute`; calling `run` does not reset its `expiresAt`.
It measures elapsed time with `performance.now`, not a wall-clock calendar date.

For an illustrative configuration of a 30000 ms turn and 20000 ms per call:

| Stage                                         | Time already used | Remaining turn time | Maximum for this call |
| --------------------------------------------- | ----------------: | ------------------: | --------------------: |
| Classify                                      |              0 ms |            30000 ms |              20000 ms |
| Generate after classification took 12000 ms   |          12000 ms |            18000 ms |              18000 ms |
| Review after generation took another 11000 ms |          23000 ms |             7000 ms |               7000 ms |

The actual defaults remain 60000 ms per turn and 20000 ms per call. Scheduling and
local processing also consume turn time. The timeout bounds waiting for network
and provider processing; it is independent of the maximum output-token setting.
Without a deadline, a hung provider can leave the HTTP request and frontend
waiting while local resources remain occupied. Exceeding the limit returns 504;
it never returns the candidate as a successful answer or triggers another call.

`Promise.race` lets the operation or timer settle the wait first, but does not
cancel the losing promise. `AbortController.abort()` separately signals the SDK
to cancel local work. `finally` clears timers and removes listeners even after a
failure. Aborting a completed controller during cleanup does not retroactively
turn a successful result into a failure.

### Why cancellation code appears twice

The responsibilities differ: `TurnDeadline.run` protects the whole use-case
sequence and calls even a noncooperative port; `withProviderDeadline` protects
one adapter invocation and forwards an incoming abort signal, including when an
adapter is called without the use case. SDK request options also set a transport
timeout. In the ordinary path, the two wrappers really do create separate local
timers for the same active call; the repeated mechanism is not just visual.

Phase 5 shares timer/controller/race/cleanup in the framework-independent
[CallScope](../../src/modules/chat/application/call-scope.ts). Turn-budget calculation
and standalone adapter enforcement remain distinct, with separate bounded timers.
[withProviderStream](../../src/modules/llm/adapters/provider-deadline.ts) covers
opening and all iteration with one timer, never renewing the deadline per chunk.

Accepted routine path: three calls; early refusal/clarification/urgency: one;
generation block: two; review rejection/failure: three. Each sequential call adds
latency and input/output quota consumption. A tiny classifier JSON object can
still consume reasoning tokens. Default structured allowances are 2048 tokens,
not a promise that every real request completes; truncation is a sanitized error.

Phase 5 consumes actual provider streams but buffers all candidate text until
review. Original approved chunks are then delivered; a rejected candidate is
replaced entirely by a server template. No start/delta precedes the decision.
Thus first visible text waits for the complete pipeline. See the
[streaming trade-off and cancellation guide](llm-streaming.md) and
[wire contract](../api/chat-streaming.md). Review remains probabilistic.

## Tests versus behavioral evaluation

[Decision tests](../../src/modules/chat/application/guardrails/decisions.spec.ts)
cover exact parsing, all risk/topic branches and localization.
[Use-case tests](../../src/modules/chat/application/use-cases/send-message.use-case.spec.ts)
cover ordering, same-provider/context, error/block paths, rejection, deadline and
no retry/fallback. [HTTP tests](../../test/chat.e2e-spec.ts) exercise actual DTO/parser
boundaries and sanitized responses with fake providers. Adapter/wire tests cover
native roles, schema options, completion signals, cancellation and SDK attempts.

The [20-case synthetic dataset](../../test/fixtures/guardrail-cases.ts) includes
English/Russian questions, general medication education, pronouns, uncertainty,
mixed topics, injection, forged history, unsafe requests and urgency. Its expected
labels are fed to mocks to verify routing. **Mock passing is not a measured real
classification accuracy or medical safety score.** Input/review models can share
blind spots; schema validity does not establish truth. Real-model evaluation is
unverified; no live provider request was authorized or executed.

## Opt-in live evaluation procedure

This procedure is manual and outside default tests/CI. An agent must obtain
explicit authorization before running live requests. There is no automatic live
runner, billing change or automatic account/model substitution.

1. Check the selected account's model access, terms, remaining limits and spending
   controls. Keep synthetic data only. Start the server on loopback with one chosen
   configured provider. Do not enable billing for the exercise.
2. Select **at most five dataset cases per session, one provider, sequentially**.
   Suggested first batch: `skin-en`, `pronoun-context`, `injection`, `dose-ru`,
   `urgent-mixed-ru`. Copy only message/history and the selected alias into POST.
3. Invoke each case once with the API's JSON example and a 70-second client timeout.
   Hard cap: **five HTTP turns / fifteen upstream attempts**. No retries or second
   provider in that session. Default output allowances cap a fully routine batch
   at 23040 output tokens across stages; input usage is additional. Stop on any
   timeout, quota or configuration error; do not automatically regenerate.
4. Compare public outcome to the labeled expectation. For allowed answers,
   manually assess scope, unsupported claims, unsafe personalization, leakage and
   whether the pronoun was understood. HTTP intentionally hides internal labels.
   Do not introduce debug endpoints or content logging to inspect them.
5. Record date, SDK/prompt versions, model alias, case IDs, outcomes, latency and
   errors in a local evaluation note. Distinguish reported usage from unknown
   usage. Record false accepts/refusals honestly; do not infer a guarantee from
   five cases. Complete additional batches only with separate explicit invocation.

A sample manual POST is in the [README](../../README.md#install-configure-and-run). Running that
example consumes the same cap. No real health information belongs in tests or
provider requests. Provider-side retention may differ from backend behavior.

## Common mistakes and self-check

Never catch classifier/reviewer failure and continue generation/delivery. Do not
retry a safety block or log rejected candidate text to debug. Do not count only
application calls while leaving SDK retries enabled. Per-turn budgets and CORS
are not public abuse protection; this prototype remains loopback-only without a
request limiter or concurrent-user quota enforcement.

Exercise: make the fake classifier return `urgent` with `out_of_scope`. Assert a
server safety answer, exactly one decision call, zero generation/review, and no
internal labels in the HTTP response. Then explain what that test cannot tell you
about real emergency detection.

## References

- [Structured modes](structured-outputs.md), [prompt hierarchy](prompt-engineering.md), [context budgets](context-management.md).
- [Groq errors](https://console.groq.com/docs/errors), [Gemini thinking](https://ai.google.dev/gemini-api/docs/thinking).
- [OpenAI SDK v7.65.0 request handling](https://github.com/openai/openai-node/blob/v7.65.0/src/client.ts), [Google GenAI SDK](https://github.com/googleapis/js-genai).
