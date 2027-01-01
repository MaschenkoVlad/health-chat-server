# Owner-scoped conversations — Phase 6C and optional Phase 8D

All routes require `Authorization: Bearer <accessToken>`. The guard verifies the
token and current session; ownership always comes from that verified identity.
Cookie-only requests cannot access these resources. Auth/private responses use
`Cache-Control: no-store`; SSE adds `no-transform` and `X-Accel-Buffering: no`.

Guest `/api/chat/message` shares the [chat text validation](chat.md#request).
`/api/chat/models` and `/api/health` remain unchanged.
Guests never create database records. There is no guest import, private-to-guest
fallback, title-generation model call or automatic regeneration. The optional
[metadata operations](#replay-safe-metadata-operations) support manual retries.
Reading saved chats, keeping local drafts and using the PWA need no new endpoint.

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
only the original POST allows omission and selects `New conversation`. No
ownership, session or internal prompt fields are returned. Both pagination APIs
use **null** for the terminal marker.

| Method/path                             | Input                      | Success                                                              |
| --------------------------------------- | -------------------------- | -------------------------------------------------------------------- |
| POST `/api/conversations`               | `{}` or `{title}`          | 201, Summary                                                         |
| GET `/api/conversations?cursor=…`       | Omit cursor initially      | 200, `{items:Summary[],nextCursor:string \| null}`                   |
| GET `/api/conversations/{id}?before=…`  | Omit before initially      | 200, `{conversation:Summary,turns:Turn[],nextBefore:number \| null}` |
| PATCH `/api/conversations/{id}`         | `{title,expectedRevision}` | 200, Summary                                                         |
| DELETE `/api/conversations/{id}`        | No body                    | 204; cascade turns                                                   |
| POST `/api/conversations/{id}/messages` | Private message below      | 200, existing JSON or SSE                                            |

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
On these Phase 6 routes a stale revision or duplicate clientTurnId returns 409
`CONFLICT`. Auth failure is
401 `UNAUTHENTICATED`. Known ownership/revision/duplicate failures precede model
calls. Model/context/provider errors retain the [guest contract](chat.md).

## Replay-safe metadata operations

Use **POST `/api/conversation-operations`** during a deliberate **Sync changes**
action. Send one JSON object per request with `Content-Type: application/json`
and the [bearer access token](auth.md). Use no query parameters. Each row below
lists the exact required fields in addition to `kind` and a stable client-generated
UUID `operationId`. The server derives the account. Arrays, extra fields, supplied
fingerprints, account IDs, credentials, turns, prompts and model options fail validation.

| `kind`   | Additional fields                             | Successful result                                         |
| -------- | --------------------------------------------- | --------------------------------------------------------- |
| `create` | `title`                                       | New server UUID, revision 0                               |
| `rename` | `conversationId`, `expectedRevision`, `title` | Matched revision plus one, even if the title is unchanged |
| `delete` | `conversationId`, `expectedRevision`          | Matched chat and its turns removed, revision `null`       |

Titles follow the [same rules](#canonical-shapes), including trimming and NUL
rejection. `conversationId` is a server UUID. Use the last known integer revision
(0..2147483646). A committed private turn can also advance that revision.
Both first success and replay return HTTP **200** and the same four-field receipt.

### Example and lost acknowledgement

Send this synthetic request once.

```json
{
  "operationId": "20000000-0000-4000-8000-000000000001",
  "kind": "create",
  "title": "Morning routine"
}
```

If the connection closes without a usable response, keep the exact request
unresolved. Send it unchanged on the next deliberate **Sync changes** for the
same account. If the first request committed, the retry returns its original
receipt. If it rolled back, the retry can apply it once. A sample receipt follows.

```json
{
  "operationId": "20000000-0000-4000-8000-000000000001",
  "kind": "create",
  "conversationId": "30000000-0000-4000-8000-000000000001",
  "appliedRevision": 0
}
```

Map the local chat to this server ID. Resolve dependent operations in order.
The receipt records a past commit. A later rename, private turn or deletion does
not change it. Refresh known IDs through authenticated `GET /api/conversations/{id}`
and refresh list pages as needed. A fresh detail 404 removes that chat from the
account's current view. Absence from a paginated list proves nothing about deletion.

### Conflicts and recovery

The account and operation UUID identify one committed result across sessions.
The server compares the kind and every argument after trimming titles and
lowercasing UUIDs. JSON key order is irrelevant. Title case and internal
whitespace matter. Reusing the example ID with `"title": "Evening routine"`
after success returns HTTP 409, even after deletion.

```json
{
  "statusCode": 409,
  "code": "OPERATION_ID_REUSED",
  "message": "Operation ID already used for another request."
}
```

| Error                                            | Client action                                                                                        |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| 400 `INVALID_REQUEST` or 413 `PAYLOAD_TOO_LARGE` | Stop and correct the request.                                                                        |
| 401 `UNAUTHENTICATED`                            | Pause until the same account has a valid session. A refresh cookie alone cannot submit an operation. |
| 404 `NOT_FOUND`                                  | Missing and foreign targets look identical. Reconcile the known ID with a detail GET.                |
| 409 `REVISION_CONFLICT`                          | Fetch the latest detail and let the user decide. Never silently replace the expected revision.       |
| 409 `OPERATION_ID_REUSED`                        | Stop and reconcile the original operation. A changed decision needs a fresh UUID.                    |
| Timeout, disconnect, 5xx or unusable response    | Keep the operation unresolved for an explicit retry with the same ID and body.                       |

Respect existing throttling, including [auth POST limits](auth.md) during session
recovery. A 429 should pause retries. Bearer conversation routes have no separate
auth POST counter. No automatic sending, draft upload, history import, model
calls, Background Sync or global change feed are part of this protocol.
Keep generation recovery separate using [clientTurnId](#sending-and-recovery-handoff).
See [transaction ordering and retention](../adr/006-conversation-operation-receipts.md)
and the [PostgreSQL tests](../../test/phase8d.database.e2e-spec.ts).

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
