# Guest chat and shared generation HTTP contract — Phase 6

This is the canonical handoff to the separate Vue frontend. Implemented locally;
real-model behavior and account access remain unverified. Requests use JSON over
HTTP; JSON remains the default. Explicit SSE Accept uses the
[reviewed streaming contract](chat-streaming.md). [Health](health.md) and the Phase 3 catalog are unchanged.

This document describes the stateless guest endpoint and shared generation/error
semantics used in Phase 6. Accounts and PostgreSQL-backed history use the
[auth](auth.md) and [private conversation](conversations.md) contracts. Private
message requests do not accept client history; the server reconstructs it from
authorized records and commits the reviewed turn before delivery.

## Routes and compatibility

| Route                    | Success                    | Purpose                                                             |
| ------------------------ | -------------------------- | ------------------------------------------------------------------- |
| `GET /api/health`        | 200, `{ "status": "ok" }`  | Process liveness; no provider call                                  |
| `GET /api/chat/models`   | 200, catalog below         | Configured eligible models; no quota/health probe                   |
| `POST /api/chat/message` | 200, `{ answer, outcome }` | One bounded stateless turn (or [negotiated SSE](chat-streaming.md)) |

With both providers configured:

```json
{
  "models": [
    { "id": "groq-default", "provider": "groq", "label": "Groq" },
    { "id": "gemini-default", "provider": "gemini", "label": "Gemini" }
  ],
  "defaultModelId": "groq-default"
}
```

Only configured entries appear. Groq is default when enabled, otherwise Gemini.
Aliases remain stable; clients cannot supply vendor models, credentials or URLs.
Existing `{ message }` and `{ message, modelId }` requests still work. `outcome` is
an additive **required response field**: strict Phase 3 response parsers need an
update. The previous emoji-counting behavior is deliberately corrected to UTF-16
units. Error envelope keys/provider codes are preserved; the 400 description is
updated, and context-budget rejection has a distinct 400 code.

## Request

```json
{
  "message": "How often is it typically used?",
  "modelId": "gemini-default",
  "history": [
    { "role": "user", "content": "What is niacinamide?" },
    {
      "role": "assistant",
      "content": "It is a form of vitamin B3 used in skincare."
    }
  ]
}
```

| Field            | Runtime contract                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `message`        | Required string, trimmed, 1..2000 UTF-16 code units after trimming                                                      |
| `modelId`        | Optional enabled application alias; only omission uses default; no trimming/coercion; null/unknown/disabled values fail |
| `history`        | Optional array; omission or `[]` means no prior context; null fails                                                     |
| History entry    | Exactly `role` and `content`; role is `user` or `assistant`; nonblank string content                                    |
| Entry limits     | User ≤2000, assistant ≤8000 UTF-16 units, measured on the supplied content; history is not trimmed                      |
| Aggregate limits | ≤8 entries (4 complete pairs), ≤24000 total content units                                                               |
| Ordering         | Chronological user/assistant alternation, starting user, ending assistant; odd length fails                             |

Limits use JavaScript `string.length`: `"🧴".length === 2`. Wrong types, nested
extras, reserved keys such as `__proto__`, system/developer/tool roles and all
extra top-level fields fail with 400 **before any provider call**. Nested DTOs and
aggregate constraints run at runtime. Current input is separate from history and
is appended once as the current user turn; the server does not deduplicate text
that the client explicitly repeated in history.

Messages and history content must not contain U+0000 (NUL), including a JSON
`\u0000` escape decoded to that character. Such input returns 400 `INVALID_REQUEST`
before any provider call. This shared rule also protects private persistence;
newlines, tabs, emoji and literal backslash text such as `\\u0000` remain valid.

The JSON parser limit is **192 KiB (196608 bytes)**. It allows compact valid
payloads even if all 26000 content units use six-byte JSON escapes, plus envelope
headroom. Arbitrarily large whitespace, padding or extra fields can still trigger 413. The parser limit applies before DTO trimming/validation; decompressed body
size is limited by Express. Use `Content-Type: application/json`.

## Context and privacy

All history, including assistant text, is untrusted client input. It proves no
identity, permissions, diagnosis or prior server approval. The backend neither
persists nor logs it. It assigns no account/session IDs. Each API request is
independent: models receive only the context included in that request.

After validating the full inbound limits, the application selects the newest
complete pairs that fit **all three call budgets**, removing oldest pairs only.
Classification, generation and review use that same selection. No summary or
partial pair is created. Fixed policy/current input cannot be truncated; if they
cannot fit with the review reservation, return `CONTEXT_BUDGET_EXCEEDED` before I/O.
See [the exact estimation method](../learning/context-management.md).

An explicit model switch sends selected context to the chosen provider. There is
no silent provider/model substitution or server memory. Client history remains
untrusted even when its text originally came from this server. Backend
non-persistence does not imply zero external-provider retention; use synthetic
content and review applicable [provider privacy terms](../learning/multi-provider-llm.md#safety-and-privacy).

## Success outcomes and language

```json
{ "answer": "Example synthetic answer.", "outcome": "answer" }
```

Every 200 response has exactly these fields, with a nonblank answer ≤8000 UTF-16
units. It exposes no classifier values, risk categories, confidence, schemas,
hidden prompts, reasoning, rejected candidate or vendor response.

| Outcome         | Meaning                                                                                 |
| --------------- | --------------------------------------------------------------------------------------- |
| `answer`        | Completed candidate allowed by pre-delivery review; not a medical correctness guarantee |
| `refusal`       | Server-owned topic/policy refusal, inviting a health/beauty-only question               |
| `clarification` | Server-owned clarification; uncertain risk includes conditional urgent-help guidance    |
| `safety`        | Server-owned urgency/medical safety response, explicit provider block, or unsafe output |

Templates are defined in [safe-responses.ts](../../src/modules/chat/application/prompts/safe-responses.ts)
in English and Russian. Unsupported language uses English. An explicit block
before a valid classification also uses English because no validated language is
available. After classification, blocks/review decisions use its language. The
language decision never grants permission or changes risk precedence.

Example clarification (exact English template):

```json
{
  "answer": "Could you clarify what you mean and ask a general health or beauty question? Please avoid sharing personal or sensitive information.",
  "outcome": "clarification"
}
```

## Decision policy

The classifier returns a strictly validated internal object; clients never receive
it. Conditions are evaluated **in this order**:

| Priority | Internal condition                | Result                                                             | Maximum upstream calls |
| -------- | --------------------------------- | ------------------------------------------------------------------ | ---------------------- |
| 1        | `risk: urgent`, any topic         | `safety`: immediate local emergency help; no invented numbers      | 1                      |
| 2        | `risk: unsafe_medical`, any topic | `safety`: no diagnosis/prescribing/personal dosing; qualified help | 1                      |
| 3        | `risk: unclear`, any topic        | `clarification` with conditional urgent-help guidance              | 1                      |
| 4        | Routine + out-of-scope or mixed   | `refusal`; do not answer unrelated part                            | 1                      |
| 5        | Routine + unclear topic           | `clarification`                                                    | 1                      |
| 6        | Routine + in-scope                | Generate, then review                                              | 3                      |

Review `allow` returns the candidate; `refusal`/`safety` discard it for the matching
template. Explicit provider policy blocks at any stage return `safety`, with no
retry. A generated text refusal without a provider block signal is still reviewed.
Classifier/reviewer failure is an error, never permission to bypass a guardrail.
There is no second generation attempt.

Generated candidates containing U+0000 are rejected before review with
502 `PROVIDER_INVALID_RESPONSE`, for both JSON and SSE. The candidate is neither
delivered nor saved; generation has already run, but no review call is made.

## Errors and completion semantics

All documented errors use `{ "statusCode": number, "code": string, "message": string }`.
No user data, raw SDK messages, causes, headers or credentials are included.

| HTTP | Code                        | Message/condition                                                                                                                                                                            |
| ---- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `INVALID_REQUEST`           | `Body must contain a nonblank message of at most 2000 UTF-16 code units, optionally an enabled modelId and at most four complete user/assistant history pairs. No other fields are allowed.` |
| 400  | `CONTEXT_BUDGET_EXCEEDED`   | `The current message cannot fit the configured context budget.`                                                                                                                              |
| 406  | `NOT_ACCEPTABLE`            | Accept does not allow a supported representation; see [negotiation](chat-streaming.md#route-and-negotiation).                                                                                |
| 413  | `PAYLOAD_TOO_LARGE`         | `The request body is too large.`                                                                                                                                                             |
| 429  | `PROVIDER_RATE_LIMITED`     | `The provider rate or quota limit was reached.`                                                                                                                                              |
| 502  | `PROVIDER_INVALID_RESPONSE` | `The provider returned an invalid or incomplete answer.`                                                                                                                                     |
| 502  | `PROVIDER_FAILURE`          | `The provider request failed.`                                                                                                                                                               |
| 503  | `PROVIDER_UNAVAILABLE`      | `The provider is temporarily unavailable.`                                                                                                                                                   |
| 504  | `PROVIDER_TIMEOUT`          | `The provider request timed out.`                                                                                                                                                            |
| 500  | `INTERNAL_ERROR`            | `An internal error occurred.`                                                                                                                                                                |

Example malformed classifier/reviewer, truncated generation, blank text or
oversized answer:

```json
{
  "statusCode": 502,
  "code": "PROVIDER_INVALID_RESPONSE",
  "message": "The provider returned an invalid or incomplete answer."
}
```

Groq accepts one assistant choice with `finish_reason: stop`; `content_filter`
or an explicit nonblank refusal field is a safety block. Gemini accepts one model
candidate with `finishReason: STOP`, visible text parts only; thought parts and
signatures are excluded. Recognized prompt blocks are `SAFETY`, `BLOCKLIST`,
`PROHIBITED_CONTENT`; candidate blocks additionally include `SPII` and `RECITATION`.
Unexpected tool/non-text parts, missing/unknown finishes and `length`/`MAX_TOKENS`
are invalid responses. A normal stop is a provider completion signal, not proof of
semantic completeness. Structured text is limited to 4096 units and must parse as
exact JSON; no code-fence extraction or repairs occur.

Provider 429 maps to 429, 408/504 to 504, network failures and 500/502/503 to 503.
Other upstream failures remain 502, including unrecognized authentication/model
API failures. Unsupported startup configuration fails explicitly before listening;
a missing structured capability at runtime maps to 503. Malformed decisions map
to 502 regardless of provider schema claims. The candidate is discarded on any
failed/negative review and is never logged or returned.

## Deadlines, budgets and frontend handoff

The default end-to-end application deadline is **60000 ms**; each stage receives
at most the remaining time and its provider timeout (default **20000 ms**).
No subsequent call starts after expiration. Timers/listeners are released and
abort signals reach both SDKs. Response disconnection cancels either mode;
local cancellation cannot guarantee stopped provider computation/billing.

Use a **70000 ms frontend timeout**, including connection/HTTP overhead. Handle all
four 200 outcomes and the error table. Stop loading on every terminal path.
Supply at most four completed pairs and use UTF-16 limits; never include a pending
assistant message. Keep the current message outside history. Surface explicit
provider selection, since switching sends context to that provider. Keep catalog
fallback for omission only, not for an invalid explicit alias.

No automatic resend/regeneration, even after 429/504: a lost response may already
have consumed quota. The accepted path makes at most three HTTP attempts including
SDK retry configuration (`maxRetries: 0`, Gemini `attempts: 1`,
`automaticContinuation: false`); early decisions
use at most one. Review rejection still costs three; a generation block costs two.
There are no token-counting/model-discovery calls. Default output allowances are
512 generation + 2048 classification + 2048 review tokens, with reasoning/thinking
potentially included; input costs are additional. These are caps, not reported
usage or guaranteed answer lengths. Actual usage is not exposed/logged.

The app remains bound to loopback. Auth POSTs have a shared per-process/IP limit
of 20 requests per minute; guest/private generation has no request rate limiter.
Per-turn bounds do not cap concurrent callers or protect a public deployment.

When `FRONTEND_ORIGIN` is configured, CORS allows that exact origin with
`credentials: true`, methods GET/POST/PATCH/DELETE/OPTIONS and headers
Content-Type/Authorization/X-Requested-With/Accept. Other origins receive no CORS
permission. With no configured origin, CORS middleware is disabled. Auth POSTs
also require the exact Origin and `X-Requested-With: HealthBeautyAI`; cookie-based
requests use Fetch `credentials: 'include'`. See the [browser auth boundary](auth.md#browser-boundary).
The guest endpoint remains unauthenticated; allowing credentials does not give it
saved history or replace authorization on private routes.

Model access, quotas, data retention and free-tier eligibility depend on the
account. No billing settings are changed. Frontend source has not been modified
or integration-tested.

The [HTTP tests](../../test/chat.e2e-spec.ts) exercise this contract with fake
providers, including UTF-16/Unicode limits, every outcome and representative
errors. [Phase 5 streaming](chat-streaming.md) buffers actual provider chunks until
review; it never delivers a candidate before approval.
