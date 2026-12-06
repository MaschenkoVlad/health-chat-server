# Chat API contract

## Status and scope

Implemented in Phase 2A for local educational use only. One message produces one
non-streaming answer via Groq. No history, persistence, authentication, streaming,
client model selection or fallback exists. The frontend has not been updated.
Use the existing exact-origin [CORS settings](health.md#cors); CORS is not
authorization or quota protection.

## Request and success

```http
POST /api/chat/message HTTP/1.1
Host: 127.0.0.1:3000
Content-Type: application/json

{"message":"What is a moisturizer?"}
```

```http
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8

{"answer":"Example synthetic answer."}
```

This answer is a fixture, not a recorded model response. The controller explicitly
overrides Nest's default POST 201 to 200. `answer` is trimmed, nonempty final text
from a completed provider response. Model text may contain Markdown; clients
should render it as untrusted content. Model-generated topic/medical refusals
also return answer text with 200, not classified safety events. Reliable refusal
behavior has not been demonstrated.

The body must be an object containing only `message`, a string. The DTO trims
leading/trailing JavaScript whitespace and then requires 1..2000 Unicode code
points (`class-validator` length semantics), not bytes or tokens. Missing, null,
empty/whitespace-only, non-string and oversized messages fail. Extra fields such
as `system`, `instructions`, `provider`, `model`, `role`, `messages` and `history`
fail. No implicit string coercion is enabled. The existing Express JSON parser
also caps bodies at 100 KiB and rejects malformed JSON. Invalid input never calls
the port.

The [validation pipe](../../src/modules/chat/presentation/dto/chat-validation.pipe.ts)
checks the raw object's keys before standard DTO transformation. This also rejects
reserved extras such as `__proto__` and `constructor`, which Nest/class-transformer
otherwise remove or skip before whitelist validation.

Validation runs in [configureApp](../../src/configure-app.ts), shared by production
and tests. The [DTO](../../src/modules/chat/presentation/dto/send-message.dto.ts)
stays in presentation. Credentials, URL, model and prompt are server-owned.

## Error envelope

Errors from this chat operation use this fixed three-field shape:

```json
{
  "statusCode": 429,
  "code": "PROVIDER_RATE_LIMITED",
  "message": "The provider rate or quota limit was reached."
}
```

| HTTP | `code`                      | Exact `message`                                                                    |
| ---- | --------------------------- | ---------------------------------------------------------------------------------- |
| 400  | `INVALID_REQUEST`           | `Body must contain only message: a string of 1 to 2000 characters after trimming.` |
| 413  | `PAYLOAD_TOO_LARGE`         | `The request body is too large.`                                                   |
| 429  | `PROVIDER_RATE_LIMITED`     | `The provider rate or quota limit was reached.`                                    |
| 504  | `PROVIDER_TIMEOUT`          | `The provider request timed out.`                                                  |
| 503  | `PROVIDER_UNAVAILABLE`      | `The provider is temporarily unavailable.`                                         |
| 502  | `PROVIDER_INVALID_RESPONSE` | `The provider returned an invalid or incomplete answer.`                           |
| 502  | `PROVIDER_FAILURE`          | `The provider request failed.`                                                     |
| 500  | `INTERNAL_ERROR`            | `An internal error occurred.`                                                      |

DTO and JSON parser errors share the same 400 message, without submitted values
or field names. Unknown routes retain the existing Nest 404 envelope described in
[health.md](health.md#errors-and-lifecycle); routing errors are outside this operation.

The [adapter](../../src/modules/llm/adapters/groq.adapter.ts) maps SDK timeout
errors and upstream HTTP 408/504 to `timeout`; network failures and upstream
500/502/503 to `unavailable`; upstream 429 to `rate_limit`. Other upstream failures,
including invalid credentials, denied model access and invalid provider parameters,
map to `upstream_failure`. They are backend/provider errors, not HTTP 400 errors
attributed to a valid user message.

Missing or empty content, missing choices/message, multiple choices, non-assistant
messages, tool/function calls and finish reasons other than `stop` are invalid
responses. In particular, `length` is rejected so truncated text is not presented
as complete. The application receives only a sanitized category; the
[controller](../../src/modules/chat/presentation/controllers/chat.controller.ts)
maps it to the table. Raw SDK errors, causes, headers, keys and conversation content
are never included. No provider `Retry-After` header is forwarded.

## Limits and lifecycle

- Each call sends one server system message and one user message. Follow-up
  questions have no memory. No backend conversation storage or prompt logging exists.
- Timeout defaults to 20 seconds; SDK/application retries are disabled. A timeout
  or lost response does not prove Groq stopped or consumed no quota. Repeating a
  request is a new generation; there is no idempotency guarantee.
- The output budget defaults to 512 completion tokens, including model reasoning.
  Exhausting it may yield 502 even when partial text exists. No usage is reported
  or estimated.
- HTTP disconnects are not propagated to Groq in this phase. The SDK request may
  continue until completion or timeout. AbortSignal support was inspected;
  end-to-end disconnect handling is deferred with streaming lifecycle work.
- The system prompt guides topic/language/medical behavior but is not a security
  guarantee. There is no classifier, semantic output check or safety evaluation.
  Responses may be unsafe or unrelated. Do not expose this endpoint publicly or
  use it for medical decisions.
- Backend statelessness does not establish provider retention policy. Use synthetic
  examples; real user health data is unnecessary for development.

Configuration bounds and startup instructions are in the [README](../../README.md#environment-configuration).
The [learning guide](../learning/llm-integration.md) explains roles and tokens.
The system prompt is not served through any public API endpoint.

## Verification

[chat.e2e-spec.ts](../../test/chat.e2e-spec.ts) uses the real Nest pipeline and a
fake port. It covers success, trimming, Unicode boundaries, invalid/extra/malformed/
oversized bodies, mapped categories, unknown failures, independent calls and health.
The health suite checks CORS. Adapter/use-case tests are linked from the
[architecture guide](../architecture/overview.md). These deterministic tests
validate software contracts, not live model compliance.
