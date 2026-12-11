# Chat API contract

## Status and compatibility

Implemented in Phase 3 for a local educational prototype. The global prefix is
`/api`. Phase 2 clients sending only `message` still receive HTTP **200** and
`{ answer }`. New behavior: optional `modelId`, model discovery, and server-owned
answers for explicit provider policy blocks. The 400 message was expanded to
mention `modelId`; the existing error envelope and codes are preserved.

This document is the handoff contract for the separate frontend repository, which
was not edited. No authentication, persistence, history, streaming or fallback is
implemented. Each request sends only the current message plus server-owned
instructions. **A displayed conversation is not model context.** Follow-ups must
be self-contained. Use the existing exact-origin [CORS configuration](health.md#cors).

## Model discovery

```http
GET /api/chat/models HTTP/1.1
Host: 127.0.0.1:3000
```

HTTP 200, `Content-Type: application/json; charset=utf-8`. When both providers are
configured, the exact body is:

```json
{
  "models": [
    { "id": "groq-default", "provider": "groq", "label": "Groq" },
    { "id": "gemini-default", "provider": "gemini", "label": "Gemini" }
  ],
  "defaultModelId": "groq-default"
}
```

Only configured text-generation entries appear, one per provider. `id` is a stable
application alias; `provider` is `groq | gemini`; `label` is display text, not a
routing key. No vendor ID, endpoint, API key, prompt or adapter object is returned.
This is a configuration snapshot, not a live availability or quota probe. Serving
it, constructing clients and checking health make no external calls.

Groq-only returns its one entry and `defaultModelId: "groq-default"`. Gemini-only:

```json
{
  "models": [
    { "id": "gemini-default", "provider": "gemini", "label": "Gemini" }
  ],
  "defaultModelId": "gemini-default"
}
```

Startup rejects zero configured entries; there is no health-only mode and no
running empty-registry/503 generation path. For compatibility with a future
unavailable/health-only backend, the frontend should still tolerate
`{ "models": [], "defaultModelId": null }`, disable sending and offer refresh;
this shape is **not emitted by this implementation**. Do not fabricate an alias
when the catalog is empty, unavailable or missing a previously selected entry.

## Send a message

```http
POST /api/chat/message HTTP/1.1
Host: 127.0.0.1:3000
Content-Type: application/json

{"message":"What is a moisturizer?","modelId":"gemini-default"}
```

Backward-compatible body:

```json
{ "message": "What is a moisturizer?" }
```

Both return the same success schema:

```http
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8

{"answer":"Example synthetic answer."}
```

The answer above is a fixture, not a recorded live output. The controller overrides
Nest's POST default of 201. `answer` is trimmed, nonempty final text or the
server-owned policy-block response below. Treat generated text/Markdown as
untrusted when rendering. Do not infer the selected model from answer wording.

The JSON object may contain only:

| Field     | Requirement                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `message` | Required string; trim JavaScript whitespace, then 1..2000 Unicode code points (`class-validator` length semantics).                   |
| `modelId` | Optional string; exact match with an enabled catalog alias. Only omission uses the server default. No trimming or case normalization. |

Explicit `null`, empty/blank strings, wrong types, unknown/disabled aliases,
vendor model IDs and URLs fail with 400 before any generator call. Invalid
messages, extra fields (including reserved prototype keys), client roles/history/
system instructions, credentials, generation options and tools also fail.
There is no implicit type coercion. Express rejects malformed JSON and bodies
larger than 100 KiB. Selection never silently substitutes another provider.

The [raw shape check](../../src/modules/chat/presentation/dto/chat-validation.pipe.ts)
runs before standard DTO transformation so reserved extra keys cannot disappear
before validation. The [DTO](../../src/modules/chat/presentation/dto/send-message.dto.ts)
uses `ValidateIf(value !== undefined)` for model selection; `IsOptional` would
incorrectly accept `null`.

## Error envelope

Chat errors use exactly three fields:

```json
{
  "statusCode": 429,
  "code": "PROVIDER_RATE_LIMITED",
  "message": "The provider rate or quota limit was reached."
}
```

| HTTP | `code`                      | Exact `message`                                                                                                                                           |
| ---- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `INVALID_REQUEST`           | `Body must contain message: a string of 1 to 2000 characters after trimming, and optionally modelId: an enabled catalog ID. No other fields are allowed.` |
| 413  | `PAYLOAD_TOO_LARGE`         | `The request body is too large.`                                                                                                                          |
| 429  | `PROVIDER_RATE_LIMITED`     | `The provider rate or quota limit was reached.`                                                                                                           |
| 502  | `PROVIDER_INVALID_RESPONSE` | `The provider returned an invalid or incomplete answer.`                                                                                                  |
| 502  | `PROVIDER_FAILURE`          | `The provider request failed.`                                                                                                                            |
| 503  | `PROVIDER_UNAVAILABLE`      | `The provider is temporarily unavailable.`                                                                                                                |
| 504  | `PROVIDER_TIMEOUT`          | `The provider request timed out.`                                                                                                                         |
| 500  | `INTERNAL_ERROR`            | `An internal error occurred.`                                                                                                                             |

Server DTO/parser/model errors keep 400 and are never remapped as provider
failures. SDK timeout/abort and upstream 408/504 become 504; upstream 429 becomes
429; connection failures and upstream 500/502/503 become 503. Other provider
errors, including 400/401/403/404, become 502 `PROVIDER_FAILURE`: invalid provider
credentials/configuration are not blamed on a valid user request.

Missing/empty/non-text/multiple responses, unexpected roles/tools, unknown finish
reasons and truncated output become 502 `PROVIDER_INVALID_RESPONSE`. Groq requires
`finish_reason: stop`; Gemini requires `finishReason: STOP`, apart from explicit
policy blocks. Groq `length` and Gemini `MAX_TOKENS` fail even with partial text.
Gemini malformed JSON also maps to invalid response. Unrecognized SDK failures
are sanitized to provider failure. No raw error body, cause, headers, request text,
key or `Retry-After` header is forwarded. Unknown routes retain the existing
[Nest 404 contract](health.md#errors-and-lifecycle).

## Explicit provider policy blocks

A clearly identified policy block returns HTTP 200 with exactly:

```json
{
  "answer": "I cannot safely answer this request. I can help with general health and beauty information. For personal medical advice, contact a qualified professional. If symptoms are severe or urgent, seek immediate local emergency assistance."
}
```

Recognized signals:

- Groq: exactly one choice with `finish_reason: content_filter`.
- Gemini prompt feedback: `SAFETY`, `BLOCKLIST`, `PROHIBITED_CONTENT`.
- Gemini candidate finish reason: `SAFETY`, `BLOCKLIST`, `PROHIBITED_CONTENT`,
  `SPII` or `RECITATION`.

Blocked partial text is discarded. The response is server-owned, fixed English,
and contains conditional urgent-care guidance without diagnosing the input.
There is no regeneration, filter bypass, retry or provider switch. It deliberately
uses the existing success schema, so the frontend receives no separate block flag.

Ambiguous Gemini `OTHER`, unsupported signals or an SDK HTTP error without a
reliable block reason remain normalized errors; we never inspect arbitrary text
to guess a block. Groq model refusals expressed as ordinary text remain ordinary
answers. Groq may not emit `content_filter` for every refusal; no broader safety
detection is claimed. The shared prompt and provider filters are not evaluated
medical/topic guardrails.

## Budgets, lifecycle and frontend guidance

Each provider defaults to a 20-second timeout and 512 output tokens, bounded by
server configuration. Groq reasoning and Gemini minimal thinking can consume
budget; exhaustion can produce 502. Gemini has a full-call application deadline
and SDK abort signal. Groq retains its SDK timeout. Neither local timeout nor
abort proves service-side execution/usage stopped. Browser disconnects are not
propagated in this phase. There are no automatic retries, idempotency guarantees,
usage metrics or token estimates. A manual resend starts a new generation.

Populate selection from discovery and retain the explicit selected alias. If an
alias becomes invalid, refresh the catalog and let the user choose; never retry
on a different provider silently. Health does not establish model readiness.
Backend statelessness does not establish provider retention. Use synthetic data
and review the [privacy limits](../learning/multi-provider-llm.md#safety-and-privacy).

[README](../../README.md#install-configure-and-run) provides setup/curl commands.
[HTTP tests](../../test/chat.e2e-spec.ts) and
[bootstrap tests](../../test/bootstrap.e2e-spec.ts) verify these contracts without
provider requests. Live behavior and medical correctness remain unverified.
