# Owner-scoped conversations — Phase 6C

All routes require `Authorization: Bearer <accessToken>`. The guard verifies the
token and current session; ownership always comes from that verified identity.
Cookie-only requests cannot access these resources. Auth/private responses use
`Cache-Control: no-store`; SSE adds `no-transform` and `X-Accel-Buffering: no`.

Guest `/api/chat/message` shares the [chat text validation](chat.md#request).
`/api/chat/models` and `/api/health` remain unchanged.
Guests never create database records. There is no guest import, private-to-guest
fallback, title-generation model call, offline sync or automatic regeneration.

## Canonical shapes

```ts
type Summary = {
  id: string;
  title: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
type Turn = {
  clientTurnId: string;
  sequence: number;
  message: string;
  answer: string;
  outcome: 'answer' | 'refusal' | 'clarification' | 'safety';
  modelId: string;
  createdAt: string;
};
```

IDs are UUIDs; times are ISO 8601 UTC strings. Revision starts at 0; a rename or
committed exchange increments it exactly once. Turn sequence equals post-write
revision, so gaps after renames are valid. Titles are trimmed, 1–100 UTF-16 units;
omission selects `New conversation`. No ownership/session/internal prompt fields
are returned. The task's truncated pagination types are completed here with
explicit **null** terminal markers, shared by both pagination APIs.

| Method/path                             | Input                      | Success                                                    |
| --------------------------------------- | -------------------------- | ---------------------------------------------------------- |
| POST `/api/conversations`               | `{}` or `{title}`          | 201, Summary                                               |
| GET `/api/conversations?cursor=…`       | Omit cursor initially      | 200, `{items:Summary[],nextCursor:string                   | null}` |
| GET `/api/conversations/{id}?before=…`  | Omit before initially      | 200, `{conversation:Summary,turns:Turn[],nextBefore:number | null}` |
| PATCH `/api/conversations/{id}`         | `{title,expectedRevision}` | 200, Summary                                               |
| DELETE `/api/conversations/{id}`        | No body                    | 204; cascade turns                                         |
| POST `/api/conversations/{id}/messages` | Private message below      | 200, existing JSON or SSE                                  |

Strict body DTOs reject extra fields, including `userId`, `ownerId`, `history`,
`answer`, `outcome`, system/developer instructions and prototype-related keys.
`expectedRevision` is an integer 0..2147483646; negative/fractional/string/null
values are rejected. Message text is trimmed, nonblank and at most 2,000 UTF-16
units. A saved public answer is nonblank and at most 8,000 UTF-16 units.

Messages and titles must not contain U+0000 (NUL), which PostgreSQL text/varchar
cannot store. Both decoded JSON `\u0000` and embedded NUL are rejected with
400 `INVALID_REQUEST` before conversation writes or provider calls. This covers
title creation and renaming. Generated answers containing NUL return
502 `PROVIDER_INVALID_RESPONSE` before review or commit, including when SSE was
requested: no turn/revision is saved and no SSE events are sent. Text is rejected,
not silently stripped; ordinary Unicode, newlines, tabs and literal `\\u0000`
text remain valid.

Missing and foreign conversation IDs both return 404 `NOT_FOUND`. Invalid UUID,
cursor, before marker, body or unknown query field returns 400 `INVALID_REQUEST`.
Stale revision or duplicate clientTurnId returns 409 `CONFLICT`; auth failure is
401 `UNAUTHENTICATED`. Known ownership/revision/duplicate failures precede model
calls. Model/context/provider errors retain the [guest contract](chat.md).

## Pagination and context

Each page contains at most 20 items. List order is updatedAt descending, UUID
descending as tie-breaker. The opaque base64url cursor contains the last tuple;
it is bounded and validated, not an authorization credential. Always use the
returned marker. Updates can move a conversation to the front between requests:
these are live keyset pages, not a frozen multi-request snapshot. Reload the first
page to see changes.

Turns are queried newest first with an exclusive `sequence < before` predicate,
then returned in chronological order within the page. `nextBefore` is the current
page's oldest sequence if older turns remain. Unknown markers cannot escape the
owner predicate. Load uses a consistent database snapshot for summary and turns.

Private generation ignores the browser's loaded pages. The backend reads at most
four newest `outcome=answer` pairs directly, restores chronological order, drops
oldest whole pairs until at most 24,000 UTF-16 units remain, then applies the
existing server token budget. Non-answer outcomes remain visible in saved history
but are excluded from subsequent model context. All context remains untrusted data.

## Sending and recovery handoff

Choose an enabled public alias from `/api/chat/models`; never hardcode the example
alias. A deliberate new submission gets one fresh UUID, kept for reconciliation:

```json
{
  "message": "What is a moisturizer?",
  "modelId": "gemini-default",
  "clientTurnId": "778f170d-b3c6-418d-8cea-07bb192650e4",
  "expectedRevision": 0
}
```

JSON returns only `{answer,outcome}`. SSE uses POST plus `Accept: text/event-stream`
and the unchanged [Phase 5 event contract](chat-streaming.md):
`start {requestId,modelId}`, ordered `delta {text}`, `complete {outcome}`.
The opaque SSE request ID identifies delivery, not the persisted clientTurnId.
No credentials, owner IDs, prompts or model internals enter events.

The complete approved pair **commits before headers/start/JSON bytes**. Generation
and review run outside transactions. Commit locks the session against logout,
checks active ownership/session expiry, conditionally increments revision and
inserts both messages in one row. Failure rolls both writes back and returns an
HTTP error before SSE begins. It never retries a provider to resolve conflict.

A terminal stream error or EOF without complete means delivery failed. Stop aborts
local work; observed cancellation before commit skips/rolls back persistence.
The database commit can win a late cancellation, interrupted stream or timeout:

| Time | Server                                  | Browser                                            |
| ---- | --------------------------------------- | -------------------------------------------------- |
| T0   | Review approves full answer             | Waiting                                            |
| T1   | Commit stores pair and revision         | User presses Stop                                  |
| T2   | Socket close prevents some/all delivery | Attempt appears incomplete                         |
| T3   | GET latest saved page returns pair      | Match clientTurnId and show full saved result once |

If no matching turn appears, retain the local incomplete state and allow manual
reload. A first missing result is inconclusive. Never retry generation automatically
or silently resend as guest. A repeated ID cannot create a second saved turn, but
two requests can spend provider quota before one loses the optimistic write race.
This is not exactly-once inference; Stop cannot promise no provider charges.

Synthetic CRUD example (replace placeholders with the current session/response):

```sh
curl -i http://127.0.0.1:3000/api/conversations \
  -H 'Authorization: Bearer <accessToken>' -H 'Content-Type: application/json' -d '{}'
curl -i http://127.0.0.1:3000/api/conversations \
  -H 'Authorization: Bearer <accessToken>'
curl -i http://127.0.0.1:3000/api/conversations/<conversationId> \
  -H 'Authorization: Bearer <accessToken>'
curl -i -X PATCH http://127.0.0.1:3000/api/conversations/<conversationId> \
  -H 'Authorization: Bearer <accessToken>' -H 'Content-Type: application/json' \
  -d '{"title":"Synthetic skincare notes","expectedRevision":0}'
```

Sending `/messages` with the JSON above (and optionally SSE Accept) invokes the
configured provider; do not run live generation for Phase 6 verification. The
[database tests](../../test/phase6.database.e2e-spec.ts) exercise both transports
with fake providers. Frontend navigation/offline synchronization remain separate tasks.
The default [account HTTP regressions](../../test/accounts.e2e-spec.ts) use real
guards, DTOs and use cases with mocked persistence/provider ports to cover NUL
rejection before generation or commit without requiring PostgreSQL.
