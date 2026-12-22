# ADR-004: Buffer provider streams until output review

- Status: Accepted
- Date: 2026-12-20

## Context

Phase 4 requires reviewed output. Sending candidate tokens before review would
make rejection unable to prevent initial delivery. Phase 5 needs actual provider
streams, a POST SSE contract and cancellation while preserving JSON clients.

## Decision

Keep one classify/generate/review pipeline and add stream to the existing text
port. JSON uses generate; SSE privately collects original provider chunks, then
reviews their assembled text on the same model under the same turn deadline.
Only approved chunks or a single safe template cross the presentation boundary.
Commit SSE headers after review, preserving ordinary HTTP errors until delivery.
Observe Express response lifecycle, propagate abort to SDKs and close iterators.

## Alternatives and consequences

Live unreviewed deltas violate the existing rule. Splitting a JSON completion
would not exercise real provider streaming. Duplicating the entire pipeline would
risk policy drift. The selected design preserves review and provider boundaries,
but retains a bounded buffer and does not improve first-visible-text latency.
Review errors/injection and remote cancellation uncertainty remain. There is no
persistence, fallback or automatic retry; frontend implementation is separate.

## References

- [API contract](../api/chat-streaming.md)
- [Mechanisms and official SDK references](../learning/llm-streaming.md)
- [Original review decision](003-stateless-guardrail-pipeline.md)
