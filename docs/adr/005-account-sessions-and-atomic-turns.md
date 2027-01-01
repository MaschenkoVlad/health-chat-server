# ADR-005: Session families and atomic private turns

- Status: Accepted
- Date: 2026-12-22

## Context

Phase 6 adds saved account history around an existing stateless, reviewed
Gemini/Groq pipeline. Guest behavior, model aliases and both transports must remain
compatible. A cancelled response can race with durable database state.

## Decision

Use PostgreSQL with pinned Prisma 7 and a pg driver adapter. Preserve CommonJS
generation, one lazy pool, explicit projections and application-owned persistence
ports. Store each complete approved pair in one Turn row. Use bounded keyset reads,
revision compare-and-set and unique client turn IDs. No model call runs under a lock.

Use Argon2id passwords, short fixed-purpose bearer JWTs checked against current
sessions, and opaque rotating refresh secrets in host-only HttpOnly cookies. Retain
consumed digests; serialize rotation/logout/private commit on the session row.
Commit replay revocation before returning failure. Require exact Origin/custom
header checks on all browser auth POSTs and explicit credentialed CORS.

## Alternatives and consequences

Separate user/assistant rows need additional incomplete-pair invariants; the single
row matches the existing review-before-delivery contract. JWT-only authorization
would keep logged-out tokens usable until expiry; the session lookup costs one
query but supports immediate future-request revocation. A transaction around model
calls would hold locks during unbounded external work; short snapshot/commit stages
allow concurrent quota spending, with only one revision winner persisted.

Private delivery begins after commit, so Stop cannot undo a committed pair. Clients
reconcile by clientTurnId and never automatically regenerate uncertain work. Guest
chat stays stateless. ADR-003 remains applicable to the shared generation pipeline,
but its no-persistence scope no longer describes the whole application.

## Follow-up

Frontend integration remains a separate repository task. Offline synchronization,
retention jobs, deployment hardening, tools and RAG are not introduced. See the
[learning guide](../learning/accounts-persistence.md), [auth](../api/auth.md) and
[conversation contract](../api/conversations.md) for implementation and evidence.
