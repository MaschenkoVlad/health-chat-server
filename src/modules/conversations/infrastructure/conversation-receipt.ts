import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '../../../infrastructure/database/generated/client';
import { AccountError } from '../../auth/application/account.error';
import type {
  ConversationOperation,
  ConversationReceipt,
} from '../application/conversation.port';

/** Fixed tuple order makes JSON field order irrelevant. Inputs have already passed the HTTP pipe. */
export function operationFingerprint(operation: ConversationOperation): string {
  const payload =
    operation.kind === 'create'
      ? [operation.kind, operation.title]
      : [
          operation.kind,
          operation.conversationId,
          operation.expectedRevision,
          ...(operation.kind === 'rename' ? [operation.title] : []),
        ];
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * Claim only the account/operation key. The predicted receipt becomes visible only
 * if the caller's guarded write commits in this same Read Committed transaction.
 * @see docs/adr/006-conversation-operation-receipts.md
 */
export async function claimOperation(
  tx: Prisma.TransactionClient,
  userId: string,
  operation: ConversationOperation,
): Promise<{ claimed: boolean; receipt: ConversationReceipt }> {
  const { operationId, kind } = operation;
  const fingerprint = operationFingerprint(operation);
  const conversationId =
    kind === 'create' ? randomUUID() : operation.conversationId;
  const appliedRevision =
    kind === 'create'
      ? 0
      : kind === 'rename'
        ? operation.expectedRevision + 1
        : null;
  const inserted = await tx.$executeRaw`
    INSERT INTO "ConversationOperationReceipt"
      ("userId", "operationId", "kind", "fingerprint", "conversationId", "appliedRevision")
    VALUES (${userId}::uuid, ${operationId}::uuid, ${kind}::"ConversationOperationKind",
            ${fingerprint}, ${conversationId}::uuid, ${appliedRevision}::integer)
    ON CONFLICT ("userId", "operationId") DO NOTHING`;
  if (inserted === 1)
    return {
      claimed: true,
      receipt: { operationId, kind, conversationId, appliedRevision },
    };

  // A concurrent winner may have committed after INSERT took its snapshot.
  // A separate statement sees that commit before any live conversation lookup.
  const { fingerprint: saved, ...receipt } =
    await tx.conversationOperationReceipt.findUniqueOrThrow({
      where: { userId_operationId: { userId, operationId } },
      select: {
        operationId: true,
        kind: true,
        conversationId: true,
        appliedRevision: true,
        fingerprint: true,
      },
    });
  if (saved !== fingerprint) throw new AccountError('OPERATION_ID_REUSED');
  return { claimed: false, receipt };
}
