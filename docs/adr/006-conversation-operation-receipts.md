# ADR-006 — Account-scoped conversation operation receipts

Accepted on 2026-12-30 for the optional Phase 8D backend extension.

## Context

A client can lose a successful create response before it learns the server UUID.
The Phase 6 revision predicate detects a competing write but cannot recover that
UUID. The existing turn key belongs to one conversation, disappears with it and
has separate [generation semantics](005-account-sessions-and-atomic-turns.md).
An in-memory cache would forget successes on restart. A receipt linked to a
conversation by a cascading foreign key would allow a late retry to recreate it.

## Decision

Keep one durable success per account and operation. The [migration](../../prisma/migrations/20261230000000_conversation_operation_receipts/migration.sql)
uses a composite primary key, an enum and a check on the applied revision.
The account is the only foreign key. There is no pending state or expiry.

The [bearer guard](../../src/modules/auth/presentation/bearer.guard.ts) supplies
the principal. TypeScript erases the operation union at runtime, so the
[pipe](../../src/modules/conversations/presentation/conversation-operation.pipe.ts)
selects a [concrete DTO](../../src/modules/conversations/presentation/conversation-operation.dto.ts)
by `kind` and rejects keys that Nest or class-transformer could silently remove.
The [shared validation pipe](../../src/modules/chat/presentation/dto/chat-validation.pipe.ts)
then enforces the selected DTO's fields and rejects extras. DTO decorators
normalize UUIDs and reuse the [title and revision rules](../../src/modules/conversations/presentation/conversation.dto.ts)
from ordinary conversation writes. The
[controller](../../src/modules/conversations/presentation/conversation-operations.controller.ts)
calls the application-owned [ConversationStore](../../src/modules/conversations/application/conversation.port.ts).
[ConversationsModule](../../src/modules/conversations/conversations.module.ts)
binds its `CONVERSATIONS` symbol to [PrismaConversationStore](../../src/modules/conversations/infrastructure/prisma-conversation.store.ts).
This path has no dependency on the generation use case.

## Transaction ordering

1. Open one [Prisma 7 interactive transaction](https://www.prisma.io/docs/orm/v7/prisma-client/queries/transactions)
   at `ReadCommitted`. [Lock and recheck](../../src/infrastructure/database/session-lock.ts)
   the caller's session before handling even a replay. Logout and rotation use
   the same row. Separate sessions can still race on one account.
2. [Claim the operation](../../src/modules/conversations/infrastructure/conversation-receipt.ts)
   with a parameterized [`$executeRaw` tagged template](https://www.prisma.io/docs/orm/v7/prisma-client/using-raw-sql/raw-queries).
   The result is computable before the write. Preallocate a server UUID and
   revision 0 for create, use `expectedRevision + 1` for rename or `null` for
   delete. Insert that receipt inside the transaction. Other sessions cannot
   see a partial success.
3. [`ON CONFLICT ("userId", "operationId") DO NOTHING`](https://www.postgresql.org/docs/17/sql-insert.html)
   handles only that key. If a rival aborts, this insert can proceed. If the
   rival commits, the insert affects zero rows. Read the winner in a **new
   statement** before inspecting the live chat. Under PostgreSQL 17
   [Read Committed](https://www.postgresql.org/docs/17/transaction-iso.html)
   the insert can encounter a winner outside its initial snapshot. The next
   statement sees the committed row. Compare the fingerprint and return the
   saved public projection or raise `OPERATION_ID_REUSED`.
4. Only the successful claimant mutates the conversation. A rename or delete
   includes owner, conversation ID and expected revision in the write itself.
   On zero affected rows, an owner-scoped read distinguishes missing or foreign
   from stale. Either failure throws, rolling back the claim. An unrelated
   uniqueness error also aborts. Only after commit can the controller deliver
   the receipt. A disconnected client can retry safely.

The ordinary PATCH and private turn commit compete on the same revision.
An ordinary DELETE retains its Phase 6 owner-only behavior. It can remove a chat
after an operation commits without invalidating the receipt. The turn cascade
is unchanged.

## Consequences

The fingerprint is SHA-256 over UTF-8 JSON of a fixed tuple. The tuples are
`[kind, title]`, `[kind, conversationId, expectedRevision, title]` and
`[kind, conversationId, expectedRevision]`, respectively for create, rename and
delete. Keep this encoding stable for existing rows. No title, message, credential
or full payload enters the receipt or application logs. A digest can still reveal
equality and a predictable title can be guessed. Treat receipt storage as private.

Storage grows by one row per successful distinct operation for the lifetime of
the account. Expiry would let an old create run again. [PostgreSQL constraints](https://www.postgresql.org/docs/17/ddl-constraints.html)
remove receipts on account deletion. This provides no cross-device deletion
feed or guarantee about remote inference. Follow the [API recovery steps](../api/conversations.md#replay-safe-metadata-operations).

[Unit tests](../../src/modules/conversations/infrastructure/conversation-receipt.spec.ts)
pin fingerprint behavior. [HTTP tests](../../test/accounts.e2e-spec.ts) replace
the port. [PostgreSQL tests](../../test/phase8d.database.e2e-spec.ts) exercise
the adapter with two sessions, account isolation, a dropped acknowledgement,
concurrent writes and a forced uniqueness failure before commit.
