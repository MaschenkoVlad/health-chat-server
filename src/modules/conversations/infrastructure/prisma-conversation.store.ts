import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../infrastructure/database/database.service';
import { Prisma } from '../../../infrastructure/database/generated/client';
import { lockActiveSession } from '../../../infrastructure/database/session-lock';
import type { Principal } from '../../auth/application/auth.ports';
import { AccountError } from '../../auth/application/account.error';
import type { ChatReply } from '../../chat/application/guardrails/decisions';
import type { DialogueTurn } from '../../chat/application/context/dialogue';
import { TurnCancelledError } from '../../chat/application/ports/text-generation.error';
import type {
  ConversationCursor,
  ConversationOperation,
  ConversationStore,
  PrivateMessage,
} from '../application/conversation.port';
import { claimOperation } from './conversation-receipt';

const summarySelect = {
  id: true,
  title: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
} as const;
const turnSelect = {
  clientTurnId: true,
  sequence: true,
  message: true,
  answer: true,
  outcome: true,
  modelId: true,
  createdAt: true,
} as const;
type SummaryRow = Prisma.ConversationGetPayload<{
  select: typeof summarySelect;
}>;
const summary = (row: SummaryRow) => ({
  ...row,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/** Bounded keyset reads and short transactional writes. No transaction spans generation or delivery. */
@Injectable()
export class PrismaConversationStore implements ConversationStore {
  constructor(private readonly db: DatabaseService) {}

  /** A failed mutation must throw so the uncommitted receipt rolls back with it. */
  async applyOperation(principal: Principal, operation: ConversationOperation) {
    const { userId } = principal;
    return this.db.$transaction(
      async (tx) => {
        await lockActiveSession(tx, principal);
        const { claimed, receipt } = await claimOperation(
          tx,
          userId,
          operation,
        );
        if (!claimed) return receipt;
        const { conversationId } = receipt;
        if (operation.kind === 'create') {
          await this.createOwned(tx, userId, operation.title, conversationId);
        } else {
          const changed =
            operation.kind === 'rename'
              ? await this.renameOwned(
                  tx,
                  userId,
                  conversationId,
                  operation.title,
                  operation.expectedRevision,
                )
              : await this.deleteOwned(
                  tx,
                  userId,
                  conversationId,
                  operation.expectedRevision,
                );
          if (!changed.count) {
            // Only the conditional write decides success. Distinguish stale from inaccessible afterwards.
            await this.owned(tx, userId, conversationId);
            throw new AccountError('REVISION_CONFLICT');
          }
        }
        return receipt;
      },
      { isolationLevel: 'ReadCommitted' },
    );
  }

  async create(principal: Principal, title: string) {
    return this.db.$transaction(async (tx) => {
      await lockActiveSession(tx, principal);
      return summary(await this.createOwned(tx, principal.userId, title));
    });
  }
  async list(ownerId: string, cursor?: ConversationCursor) {
    const rows = await this.db.conversation.findMany({
      where: {
        ownerId,
        ...(cursor
          ? {
              OR: [
                { updatedAt: { lt: new Date(cursor.updatedAt) } },
                {
                  updatedAt: new Date(cursor.updatedAt),
                  id: { lt: cursor.id },
                },
              ],
            }
          : {}),
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 21,
      select: summarySelect,
    });
    const items = rows.slice(0, 20).map(summary);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > 20 && last
          ? { id: last.id, updatedAt: last.updatedAt }
          : null,
    };
  }
  async load(ownerId: string, id: string, before?: number) {
    return this.db.$transaction(
      async (tx) => {
        const conversation = await this.owned(tx, ownerId, id);
        const rows = await tx.turn.findMany({
          where: {
            conversationId: id,
            conversation: { ownerId },
            ...(before === undefined ? {} : { sequence: { lt: before } }),
          },
          orderBy: { sequence: 'desc' },
          take: 21,
          select: turnSelect,
        });
        const turns = rows
          .slice(0, 20)
          .reverse()
          .map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
        return {
          conversation: summary(conversation),
          turns,
          nextBefore: rows.length > 20 ? turns[0].sequence : null,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async rename(
    principal: Principal,
    id: string,
    title: string,
    expectedRevision: number,
  ) {
    return this.db.$transaction(async (tx) => {
      await lockActiveSession(tx, principal);
      await this.owned(tx, principal.userId, id);
      const changed = await this.renameOwned(
        tx,
        principal.userId,
        id,
        title,
        expectedRevision,
      );
      if (!changed.count) throw new AccountError('CONFLICT');
      return summary(await this.owned(tx, principal.userId, id));
    });
  }
  async delete(principal: Principal, id: string) {
    await this.db.$transaction(async (tx) => {
      await lockActiveSession(tx, principal);
      const deleted = await this.deleteOwned(tx, principal.userId, id);
      if (!deleted.count) throw new AccountError('NOT_FOUND');
    });
  }
  async snapshot(
    ownerId: string,
    id: string,
    request: PrivateMessage,
  ): Promise<DialogueTurn[]> {
    return this.db.$transaction(
      async (tx) => {
        const conversation = await this.owned(tx, ownerId, id);
        const duplicate = await tx.turn.findFirst({
          where: {
            conversationId: id,
            conversation: { ownerId },
            clientTurnId: request.clientTurnId,
          },
          select: { clientTurnId: true },
        });
        if (conversation.revision !== request.expectedRevision || duplicate)
          throw new AccountError('CONFLICT');
        const rows = await tx.turn.findMany({
          where: {
            conversationId: id,
            conversation: { ownerId },
            outcome: 'answer',
          },
          orderBy: { sequence: 'desc' },
          take: 4,
          select: { message: true, answer: true },
        });
        const pairs = rows.reverse();
        let total = pairs.reduce(
          (sum, pair) => sum + pair.message.length + pair.answer.length,
          0,
        );
        while (total > 24000 && pairs.length) {
          const removed = pairs.shift()!;
          total -= removed.message.length + removed.answer.length;
        }
        return pairs.flatMap((pair) => [
          { role: 'user' as const, content: pair.message },
          { role: 'assistant' as const, content: pair.answer },
        ]);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async commit(
    principal: Principal,
    id: string,
    request: PrivateMessage,
    reply: ChatReply,
    modelId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      await this.db.$transaction(async (tx) => {
        await lockActiveSession(tx, principal);
        if (signal?.aborted) throw new TurnCancelledError();
        await this.owned(tx, principal.userId, id);
        const changed = await tx.conversation.updateMany({
          where: {
            id,
            ownerId: principal.userId,
            revision: request.expectedRevision,
          },
          data: { revision: { increment: 1 }, updatedAt: new Date() },
        });
        if (!changed.count) throw new AccountError('CONFLICT');
        await tx.turn.create({
          data: {
            conversationId: id,
            clientTurnId: request.clientTurnId,
            sequence: request.expectedRevision + 1,
            message: request.message,
            ...reply,
            modelId,
          },
        });
        // Last observed cancellation rolls back both writes. COMMIT may still win a later race.
        if (signal?.aborted) throw new TurnCancelledError();
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ['P2002', 'P2034'].includes(error.code)
      )
        throw new AccountError('CONFLICT');
      throw error;
    }
  }
  private createOwned(
    tx: Prisma.TransactionClient,
    ownerId: string,
    title: string,
    id?: string,
  ) {
    return tx.conversation.create({
      data: { id, ownerId, title },
      select: summarySelect,
    });
  }
  private renameOwned(
    tx: Prisma.TransactionClient,
    ownerId: string,
    id: string,
    title: string,
    revision: number,
  ) {
    return tx.conversation.updateMany({
      where: { id, ownerId, revision },
      data: { title, revision: { increment: 1 }, updatedAt: new Date() },
    });
  }
  private deleteOwned(
    tx: Prisma.TransactionClient,
    ownerId: string,
    id: string,
    revision?: number,
  ) {
    // Only the original Phase 6 DELETE omits the revision predicate.
    return tx.conversation.deleteMany({ where: { id, ownerId, revision } });
  }
  private async owned(
    tx: Prisma.TransactionClient,
    ownerId: string,
    id: string,
  ) {
    const row = await tx.conversation.findFirst({
      where: { id, ownerId },
      select: summarySelect,
    });
    if (!row) throw new AccountError('NOT_FOUND');
    return row;
  }
}
