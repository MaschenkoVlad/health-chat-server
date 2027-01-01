# Accounts, PostgreSQL and atomic conversations — Phases 6 and 8D

## Implementation scope

6A introduces the [schema](../../prisma/schema.prisma), tracked migration, one
application [database client](../../src/infrastructure/database/database.service.ts)
and persistence adapters. 6B introduces identity/password/token ports, rotating
sessions and Nest guards. 6C wraps the existing reviewed pipeline in a private
use case whose return value is unavailable until the complete pair commits.
8D adds [replay-safe metadata operations](../api/conversations.md#replay-safe-metadata-operations)
using the same conversation port. [ADR-006](../adr/006-conversation-operation-receipts.md)
explains the order of the claim, conditional write and commit.

Application classes are plain TypeScript. The `IDENTITY_STORE`, `CREDENTIALS`,
`ACCESS_TOKENS` and `CONVERSATIONS` symbols bind application-owned interfaces to
adapters in Nest module factories. JWT/cookies/HTTP stay outside application logic;
Prisma types and SQL stay in infrastructure. The guest use case never calls a
persistence port. See [auth](../api/auth.md) and [conversations](../api/conversations.md)
for exact public semantics.

```mermaid
erDiagram
  User ||--o{ Session : owns
  Session ||--o{ RefreshCredential : rotates
  User ||--o{ Conversation : owns
  User ||--o{ ConversationOperationReceipt : retains
  Conversation ||--o{ Turn : contains
  User {
    uuid id PK
    string email UK
    string passwordHash
  }
  Session {
    uuid id PK
    uuid userId FK
    timestamp expiresAt
    timestamp revokedAt
  }
  RefreshCredential {
    string digest PK
    uuid sessionId FK
    timestamp consumedAt
  }
  Conversation {
    uuid id PK
    uuid ownerId FK
    int revision
  }
  ConversationOperationReceipt {
    uuid userId PK,FK
    uuid operationId PK
    enum kind
    string fingerprint
    uuid conversationId
    int appliedRevision
  }
  Turn {
    uuid conversationId FK
    uuid clientTurnId
    int sequence
    string message
    string answer
    enum outcome
  }
```

## Version-specific setup

Prisma CLI/Client/adapter-pg are pinned together at **7.10.1**, with `pg` 8.23.1.
The installed CLI's Node range includes 22.12+ within Node 22 and Node 24+;
the repository declares Node 22.15+/npm 10.9.2+. TypeScript 5.9.3 meets Prisma 7's
minimum. The workspace run used Node 26.13.1/npm 11.20.0, so npm emits the existing
project engine mismatch warning. Node 22 was not separately executed.

The `prisma-client` generator explicitly uses `moduleFormat = "cjs"`, preserving
Nest's current NodeNext/CommonJS output. Generated TypeScript goes into ignored
`src/infrastructure/database/generated`; it is compiled with the application.
Run `npm run db:generate` after `npm ci` and schema changes; do not commit generated
files or import them from core application classes. `prisma.config.ts` explicitly
loads dotenv for CLI commands; runtime configuration comes from Nest ConfigModule
and validated values, not a later process-env fallback. CLI generation needs no
database URL; migrate/status do. No pgvector integration is introduced.

One PrismaPg pool is constructed per Nest application, connects lazily, and is
disconnected on module shutdown. Maximum five connections, five-second connection
and SQL statement timeouts, thirty-second idle timeout. Interactive transactions
use Prisma's short default timeout; no lock is held during inference or streaming.
SIGINT/SIGTERM shutdown hooks are enabled. Health is liveness, not database readiness.

## Reproducible local development database

Use `.env.example` placeholders and configure a new local password plus the matching
percent-encoded `DATABASE_URL`. Never print or commit actual environment values.
Generate a separate random 32-byte JWT key with an established local random-byte
utility (for example `openssl rand -hex 32`) and store it only in `.env`.

```sh
npm ci
npm run db:generate
# After editing .env: POSTGRES_PASSWORD and DATABASE_URL must agree.
docker compose up -d db
npm run db:status
npm run db:migrate
npm run start:dev
```

The database-only Compose service pins PostgreSQL 17.7, binds 127.0.0.1:5433,
uses a named persistent volume and `pg_isready` health check. No app/queue/vector
service is added. If using an existing local service instead, create an identified
development database first. Inspect status/target before applying migrations;
never reset a populated database. No existing local database was migrated here.

For a deployment migration procedure, an operator supplies the intended URL and
runs `npm run db:migrate` (`prisma migrate deploy`), not `migrate dev` or reset.
This documents the procedure; no deployment is authorized or performed. Back up
populated databases before schema changes. If a migration fails, inspect status
and the database, repair forward or restore a backup; use Prisma `migrate resolve`
only after verifying the actual state. Never edit an applied migration to hide drift.

## Disposable integration database

This deliberately separate tmpfs container has synthetic data only. Trust auth is
restricted to the disposable loopback test endpoint; do not use it for saved data.
Use a new container/database when verifying a fresh migration. The runner never
resets or drops an existing schema, and test cleanup deletes only recorded fixture
user IDs (foreign-key cascades remove their owned fixtures).

```sh
docker run --detach --rm --name health-chat-phase6-test \
  --publish 127.0.0.1:5434:5432 --env POSTGRES_HOST_AUTH_METHOD=trust \
  --env POSTGRES_DB=health_chat_test --tmpfs /var/lib/postgresql/data postgres:17.7
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5434/health_chat_test npm run test:db
docker stop health-chat-phase6-test
```

The opt-in runner rejects non-loopback URLs, database names without `_test`, and
URL parameters. It generates the client, deploys tracked migrations, checks status,
then runs the Phase 6 and 8D database suites. It supplies Jest's `--experimental-vm-modules`
flag for the installed Prisma/pg runtime's dynamic import. Normal unit/HTTP suites
do not require PostgreSQL and skip these opt-in suites. All model ports are fake;
external fetch is disabled.

## What PostgreSQL enforces

The first migration creates five tables and a four-value outcome enum, unique indexes
and cascading foreign keys. The reviewed SQL adds checks for canonical lowercase
trimmed email, positive family lifetime, nonnegative revision, positive turn sequence
and nonempty bounded text. Application DTOs enforce exact UTF-16 lengths; PostgreSQL
`length` counts characters, so the SQL text check is a coarse second boundary.
The [second migration](../../prisma/migrations/20261230000000_conversation_operation_receipts/migration.sql)
adds an operation enum and a sixth table. Its primary key scopes replays to the
account. A check requires revision zero for creates, a positive revision for
renames and SQL NULL for deletes. A receipt survives deletion of a conversation
and its turns. Deleting the account cascades its receipts.

PostgreSQL [character types](https://www.postgresql.org/docs/17/datatype-character.html)
cannot store U+0000 (NUL). JavaScript `trim()` does not remove it, and a JSON
`\u0000` escape becomes this character after parsing. Message/title DTOs reject
NUL before provider calls or conversation writes; the shared chat pipeline rejects
NUL in generated candidates before review. This prevents discovering an unusable
message only at the final insert after generation has consumed provider quota.
The [HTTP regressions](../../test/accounts.e2e-spec.ts) verify these boundaries
with fake ports for JSON and SSE; they do not exercise actual PostgreSQL writes.

- Unique email resolves concurrent registration races; application lookup alone cannot.
- `(conversationId, clientTurnId)` is the turn primary key. A unique
  `(conversationId, sequence)` index prevents duplicate sequence numbers.
- `(ownerId, updatedAt DESC, id DESC)` supports bounded list keyset queries.
  `(conversationId, outcome, sequence DESC)` selects eligible context directly.
- Foreign keys prevent orphan records. Conversation deletion cascades turns.
  User deletion cascades conversations and sessions; session deletion cascades
  refresh digests. There is no account-deletion API in this phase.
- Owner isolation is enforced in server queries; this is not PostgreSQL RLS.

## Transactions, guards and races

The Nest bearer guard runs before controllers and verifies JWT plus current session.
It supplies a principal to the application; request bodies cannot supply identity.
Simple CRUD uses owner predicates. Private generation reads a repeatable-read
snapshot of conversation version, duplicate marker and bounded eligible history.
The transaction ends before classification → generation → review begins.

The commit port opens a new short transaction, locks the matching session with
parameterized `SELECT ... FOR UPDATE`, checks expiry/revocation, conditionally
increments the conversation where owner/id/revision match, then inserts the entire
pair. A failure rolls back the increment as well as the insert. Refresh/logout
lock the same session, so a commit cannot pass a session check while a concurrent
revocation changes that locked record. A later revocation does not remove already
saved history. Cancellation is checked again just before transaction completion;
an event after that check can still lose to COMMIT.

Both private transports call `deliverChat` only with a returned approved/committed
delivery. It owns disconnect listeners and framing/error cleanup. Approved provider
fragments remain ordered; private SSE sets no-store without losing anti-buffering.
No candidate, rejected answer, raw decision or SDK trace is stored. The UI must
reconcile an uncertain attempt using clientTurnId; see the worked Stop timeline
in the [conversation contract](../api/conversations.md#sending-and-recovery-handoff).

The [refresh timeline](../api/auth.md#concurrent-refresh-example) illustrates a
different transaction rule: return a rejection value so revocation commits before
the application raises 401. Serializing refresh does not make simultaneous reuse
safe; deliberate replay detection can force a new login.

## Data lifecycle and limits

Only registered users' approved complete pairs persist. Guest context remains
request-local. Deleting a conversation removes its database turns; it does not
delete browser caches, backups or provider-retained content. Sessions have an
absolute seven-day usability bound. Expired sessions/digests remain stored until
an operator-owned retention job is introduced; never purge consumed credentials
before their family expires. No automatic retention/deletion job is claimed.

No content/request/header/SQL-parameter logging is enabled. The global filter
sanitizes unexpected failures. Auth throttling is local; private/guest generation
still needs deployment-level abuse controls. PostgreSQL transactions cannot make
remote model execution exactly once, stop remote charges, or solve offline sync.

## Lost acknowledgement exercise

Suppose a create commits, its response never arrives and another session deletes
the conversation. What should a second **Sync changes** with the same request
return? How many chats and receipts remain for this example?

Expect the original HTTP 200 receipt with revision 0, a fresh detail GET returning
404, zero chats and one receipt. A fresh operation ID would authorize a new create.
Compare with the [socket disconnect and rollback tests](../../test/phase8d.database.e2e-spec.ts).

## Evidence

The [database/HTTP suite](../../test/phase6.database.e2e-spec.ts) groups constraints,
rotation and private-delivery tests by 6A/6B/6C. The [8D suite](../../test/phase8d.database.e2e-spec.ts)
adds operation replay and race coverage. Default CI also exercises credential
adapters, access claims, configuration and the private use case with fake ports.
Actual executed totals and remaining limits are recorded in the README after checks.

References: [Prisma 7 generator and CommonJS](https://www.prisma.io/docs/orm/v7/prisma-schema/overview/generators),
[Prisma 7 upgrade/setup](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7),
[Prisma and Nest](https://www.prisma.io/docs/guides/frameworks/nestjs),
[Prisma 7 transactions](https://www.prisma.io/docs/orm/v7/prisma-client/queries/transactions),
[PostgreSQL 17 constraints](https://www.postgresql.org/docs/17/ddl-constraints.html).
The current top-level Prisma guide may target a newer major; this repository uses
the pinned v7 APIs and generated types, not examples for a future major.

## Dependency audit

Initial installation reused a vulnerable development `cross-spawn` through Argon2's
`cross-env`, and the pinned Prisma CLI brought exact older `effect`/`mysql2` versions.
`package.json` now scopes same-major overrides to the Prisma and Argon2 subtrees:
`effect` 3.22.1, `mysql2` 3.25.0 and `cross-spawn` 7.1.1. These do not add application
features or update unrelated direct packages. PostgreSQL is the only application
driver; mysql2 is a Prisma CLI transitive dependency, not a new database integration.

Patched versions were checked against the advisories for
[Effect](https://github.com/advisories/GHSA-7589-6fvf-x4pw),
[mysql2](https://github.com/advisories/GHSA-f763-mv98-7rv9) and
[cross-spawn](https://github.com/advisories/GHSA-w3gc-668g-rf8f).
Generation, migration/status, build and tests were rerun with these pins. Remove the
overrides when the pinned parent packages incorporate compatible fixes, after
reviewing the replacement lockfile and rerunning checks. The final production audit
reports zero findings; the full install audit still reports 19 moderate and one
critical existing development-tool findings. A zero audit count is not a security
proof or deployment authorization.
