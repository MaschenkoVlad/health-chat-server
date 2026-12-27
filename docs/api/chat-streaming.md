# Reviewed chat streaming — Phase 5

## Route and negotiation

`POST /api/chat/message` accepts the unchanged [Phase 4 DTO](chat.md):
`{ message, modelId?, history? }`. Empty history is valid. Use public aliases only.
Health and model catalog are unchanged. This is a Fetch POST, not EventSource or
Nest `@Sse()`. Markdown is ordinary text; the backend does not render it.

| Accept                                      | Successful response                                                                      |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Absent, empty, `application/json`, or `*/*` | HTTP 200 JSON `{ "answer": "...", "outcome": "answer\|refusal\|clarification\|safety" }` |
| `text/event-stream`                         | HTTP 200 reviewed SSE, described below                                                   |
| Only unsupported/unacceptable ranges        | HTTP 406 JSON                                                                            |

Small negotiation rule: media types are case-insensitive. Each comma-separated
range accepts only an optional `q=0..1` with at most three decimal places; invalid
parameters/quality make that range unacceptable. Exact ranges override `type/*`,
which overrides `*/*`. Duplicate ranges use their lowest quality. SSE requires an
explicit `text/event-stream` range with positive quality, greater than JSON's
quality. Ties favor JSON. `text/event-stream;q=0, */*` selects JSON;
`application/json;q=0, */*` is 406 unless SSE is explicitly allowed.
`text/*` alone is 406. This intentionally small grammar does not support media
parameters or Accept extensions. Unsupported negotiation is checked after DTO
validation. `Vary: Accept` is set for negotiated responses.

## Safety and latency

For routine input, the selected model classifies, generates through its actual
provider stream, then reviews the entire assembled candidate. **No headers,
start event or candidate deltas are sent before review allows delivery.** Approved
provider text chunks are then emitted unchanged in order, including whitespace.
No artificial splitting, pacing, second generation, heartbeat or progress event
is used. Network/proxy chunks may combine or split these SSE frames.

The client should show its own pending state before the first byte. First visible
text waits for all three calls: this preserves pre-delivery review, not instant
visible token streaming. Review is probabilistic and remains vulnerable to error
and injection. Rejected text is discarded, never logged or delivered. Early
refusal/clarification/safety decisions skip generation and review. A reviewer
refusal or safety decision replaces every buffered chunk with one safe template.

## Wire protocol

Headers:

```http
HTTP/1.1 200 OK
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
X-Accel-Buffering: no
Vary: Accept
```

There is no compression middleware and the application sets no `Connection`
header. Express/Node `flushHeaders()` is called only when reviewed delivery starts.
Any future proxy must honor no-buffering/no-compression requirements; headers
alone cannot guarantee arbitrary proxy behavior.

Each UTF-8 frame has exactly `event: <name>\n`, `data: <JSON>\n`, then a blank
line (`\n\n`). Text is JSON-encoded, so CR/LF within text cannot inject events.
Successful routine example (IDs/text are illustrative):

```text
event: start
data: {"requestId":"20c68591-abf3-491b-baa1-582ac077efcd","modelId":"gemini-default"}

event: delta
data: {"text":"The first approved text fragment"}

event: delta
data: {"text":", followed by another fragment."}

event: complete
data: {"outcome":"answer"}

```

| Event      | Exact data schema                                                   | Rule                                                                             |
| ---------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `start`    | `{ requestId: string, modelId: string }`                            | Exactly once, first. Server-generated opaque UUID; public alias only.            |
| `delta`    | `{ text: string }`                                                  | One or more nonempty fragments; concatenate without trimming.                    |
| `complete` | `{ outcome: "answer" \| "refusal" \| "clarification" \| "safety" }` | Exactly once after deltas; sole successful terminal event. No duplicated answer. |
| `error`    | `{ code: string, message: string }`                                 | Terminal failure; never followed by complete.                                    |

Refusal/clarification/safety: `start`, exactly one `delta` containing the whole
server-owned safe text, then `complete` with that outcome. No private labels,
reasoning, vendor objects, prompts, usage or hidden configuration are exposed.

## Failure and cancellation

Before headers, errors retain the [JSON error envelope and status](chat.md#errors-and-completion-semantics):
400 DTO/model/context, 413 body limit, 429 quota/rate, 502 malformed/truncated/provider
failure, 503 unavailable, 504 deadline, 500 unexpected failure. Negotiation adds:

```json
{
  "statusCode": 406,
  "code": "NOT_ACCEPTABLE",
  "message": "Accept must allow application/json or explicitly allow text/event-stream."
}
```

After headers, HTTP status is already 200. If still writable, unexpected delivery
failure produces exactly one sanitized terminal frame, then closes:

```text
event: error
data: {"code":"STREAM_FAILURE","message":"The response stream failed."}

```

Application failures arising after commitment retain their documented
`PROVIDER_*` code/message without `statusCode`. They normally happen before headers
because the entire AI pipeline precedes delivery. No JSON response follows SSE
headers. A broken socket may prevent even an error frame. EOF without complete
is incomplete, never success. A complete received successfully is the terminal
success; trailing transport closure is normal. Do not retry/regenerate automatically.

The controller observes **response** `close`/`error`, not request `close` (which
can mean normal body parsing completion). Client abort during classification,
generation or review propagates an AbortSignal to local waits and both SDKs,
discards buffered text and requests iterator cleanup. Abort during delivery stops
further writes. Cancellation is not misreported as provider 502/504; a disconnected
client receives no terminal event. An independent SDK AbortError also closes the
cancelled connection instead of leaving it pending or reporting provider failure. Timers/listeners are detached in finally.

The existing `CHAT_TURN_TIMEOUT_MS` (default 60000, max 60000) spans all three AI
stages. Each call gets the minimum of remaining turn time and configured provider
timeout (default 20000). Streaming opening and iteration share one per-call timer.
Retries and Gemini automatic continuation are disabled. After review, each socket
drain wait has a separate 5000 ms bound; the AI deadline does not promise delivery
to a stalled client. Keep a 70000 ms frontend timeout covering connection and delivery.
Abort is local: Gemini documents that service execution/charges may continue;
Groq transport cancellation likewise has no billing/remote execution guarantee.
A noncooperative iterator is asked to return without blocking indefinitely.

Per turn, retained candidates are capped at **8000 UTF-16 units**, **24000 UTF-8
bytes**, and **8000 nonempty text chunks**; both provider iteration and application
collection cap total events at **8192** (including metadata/empty items). One
individual visible chunk must fit the character limit before joining/encoding.
Chunk objects, assembled text and review JSON are transient bounded copies, not
persistent history. JSON escaping can use six bytes per code unit; delta framing
adds under 40 bytes per retained chunk (under 368 KB total delta wire data).
SDK transport buffers are outside these application caps. Per-turn bounds do not
limit the number of simultaneous callers; this remains a local prototype.

## Manual curl and Fetch example

These examples contact the configured provider and may consume quota. They were
not run during implementation. `curl -N` disables curl output buffering; it is
protocol inspection, not proof of browser behavior. Choose an enabled alias:

```sh
curl -N --max-time 70 -i http://127.0.0.1:3000/api/chat/message \
  -H 'Accept: text/event-stream' \
  -H 'Content-Type: application/json' \
  -d '{"message":"What is a moisturizer?","modelId":"gemini-default","history":[]}'
```

Complete standalone browser example for this exact protocol (no UI/framework).
It bounds incoming framing, checks order/shapes, rejects unknown events, requires
one complete and supports user cancellation. A production Vue task should test its
parser against arbitrarily split UTF-8/frames. Do not assume each read is an event.

```js
const controller = new AbortController();
// Call controller.abort() from the Cancel button.
const timeout = setTimeout(() => controller.abort(), 70000);
let reader;
try {
  const response = await fetch('http://127.0.0.1:3000/api/chat/message', {
    method: 'POST',
    headers: {
      Accept: 'text/event-stream',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: 'What is a moisturizer?',
      modelId: 'gemini-default',
      history: [],
    }),
    signal: controller.signal,
  });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(`${error.code}: ${error.message}`);
  }
  if (
    !response.headers.get('content-type')?.startsWith('text/event-stream') ||
    !response.body
  ) {
    throw new Error('Expected SSE');
  }
  reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '',
    answer = '',
    outcome,
    started = false,
    completed = false,
    total = 0;
  const exact = (data, keys) =>
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    Object.keys(data).sort().join(',') === [...keys].sort().join(',');
  for (;;) {
    const { value, done } = await reader.read();
    total += value?.byteLength ?? 0;
    if (total > 400000) throw new Error('Stream too large');
    pending += done
      ? decoder.decode()
      : decoder.decode(value, { stream: true });
    let boundary;
    while ((boundary = pending.indexOf('\n\n')) !== -1) {
      const lines = pending.slice(0, boundary).split('\n');
      pending = pending.slice(boundary + 2);
      if (
        completed ||
        lines.length !== 2 ||
        !lines[0].startsWith('event: ') ||
        !lines[1].startsWith('data: ')
      ) {
        throw new Error('Invalid frame/order');
      }
      const event = lines[0].slice(7),
        data = JSON.parse(lines[1].slice(6));
      if (event === 'error') {
        if (
          !exact(data, ['code', 'message']) ||
          typeof data.code !== 'string' ||
          typeof data.message !== 'string'
        )
          throw new Error('Invalid error');
        throw new Error(`${data.code}: ${data.message}`);
      } else if (event === 'start') {
        if (
          started ||
          !exact(data, ['requestId', 'modelId']) ||
          typeof data.requestId !== 'string' ||
          !data.requestId ||
          typeof data.modelId !== 'string' ||
          !data.modelId
        )
          throw new Error('Invalid start');
        started = true;
      } else if (event === 'delta') {
        if (
          !started ||
          !exact(data, ['text']) ||
          typeof data.text !== 'string' ||
          !data.text
        )
          throw new Error('Invalid delta');
        answer += data.text;
        if (answer.length > 8000) throw new Error('Answer too large');
      } else if (event === 'complete') {
        if (
          !started ||
          !answer ||
          !exact(data, ['outcome']) ||
          !['answer', 'refusal', 'clarification', 'safety'].includes(
            data.outcome,
          )
        )
          throw new Error('Invalid complete');
        outcome = data.outcome;
        completed = true;
      } else throw new Error('Unknown event');
    }
    if (pending.length > 50000) throw new Error('Frame too large');
    if (done) {
      if (pending || !completed) throw new Error('Incomplete response');
      break;
    }
  }
  console.log({ answer, outcome }); // Synthetic example only; do not log real dialogue.
} finally {
  clearTimeout(timeout);
  controller.abort();
  reader?.releaseLock();
}
```

Markdown is the canonical API documentation; no OpenAPI generator is installed.
See [streaming mechanisms and verified SDK references](../learning/llm-streaming.md)
and [HTTP tests](../../test/chat-streaming.e2e-spec.ts).

## Private saved conversations (Phase 6)

The same event contract also serves POST `/api/conversations/{id}/messages` with
bearer authentication and the [private message DTO](conversations.md). The private
use case commits the approved complete pair before the shared HTTP helper calls
`SseWriter`. A commit failure is a pre-stream JSON HTTP error, never a start/delta.
Private streams set `Cache-Control: no-store, no-transform` and retain
`X-Accel-Buffering: no`; the guest header behavior remains unchanged.

The SSE requestId is distinct from clientTurnId. Error/EOF means delivery failed,
but a committed result can remain saved after disconnect. Reload the latest saved
page and match clientTurnId; display that full result once. A missing first reload
is inconclusive, so keep the incomplete attempt and allow manual reload. Never
retry generation automatically. See the [Stop timeline](conversations.md#sending-and-recovery-handoff).
