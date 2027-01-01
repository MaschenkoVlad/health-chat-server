# ADR-003: Stateless context and pre-delivery guardrail pipeline

- Status: Accepted
- Date: 2026-12-15

## Context

Phase 3 has selectable Groq/Gemini text adapters. Phase 4 requires bounded history,
structured classification, risk-first routing and a reviewed non-streaming reply
without adding persistence, frameworks or another provider selection path.

## Considered alternatives

- One universal LLM port obscures the distinction between text and decision capabilities.
- Separate classifier provider lookup risks unintended cross-provider disclosure.
- JSON-only generation requires more schema rejection than native constrained modes.
- Post-delivery review cannot prevent exposing an unsafe candidate.
- Exact upstream token counting adds requests/latency beyond the three-call budget.

## Decision

Keep the existing text port; add an application-owned structured-decision port.
Resolve both through the existing registry to the same configured adapter/model.
Use native schema modes supported by the two allowlisted models, followed by
small exact application parsers. No new dependency is needed for the two fixed
enum objects. HTTP nested validation uses existing DTO tooling.

Accept untrusted complete pairs, validate full input, then remove oldest whole
pairs against conservative per-call budgets. Reserve worst-case review candidate
serialization before classification. Keep system prompts separate from native
turns/JSON data. Use one monotonic turn deadline plus per-call limits and abort.
Return a candidate only after successful review; otherwise use a server template
or sanitized error. No regeneration, repair, retry or provider fallback.

## Consequences

Normal accepted turns cost up to three calls. Conservative review reservation can
drop more history than an exact tokenizer would. Small output caps can truncate
reasoning models and return 502. The API adds optional history and mandatory
outcome; strict frontend parsers must update. Prior assistant messages remain
untrusted, not authoritative saved history.

Safety checks are probabilistic; deterministic tests establish routing and data
boundaries only. Backend statelessness does not establish provider non-retention.
The service remains a local educational prototype without public abuse controls.

## Follow-up

Live model/account behavior remains unverified. Streaming must separately revisit
when review occurs and what, if any, unvalidated text may be delivered. This ADR
does not authorize implementing that phase.

Phase 5 now preserves this review rule with bounded private provider streams,
as recorded in [ADR-004](004-reviewed-provider-streaming.md).

## References

- [API contract](../api/chat.md)
- [Architecture](../architecture/overview.md)
- [Guardrails](../learning/guardrails.md)
- [Registry decision](002-configured-model-registry.md)
