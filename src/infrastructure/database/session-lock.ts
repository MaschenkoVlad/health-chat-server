import type { Prisma } from './generated/client';
import type { Principal } from '../../modules/auth/application/auth.ports';
import { AccountError } from '../../modules/auth/application/account.error';

/** Every revocation/rotation/private commit locks the same row; no LLM work under lock. */
export async function lockActiveSession(
  tx: Prisma.TransactionClient,
  principal: Principal,
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${principal.sessionId}::uuid AND "userId" = ${principal.userId}::uuid FOR UPDATE`;
  const active = await tx.session.findFirst({
    where: {
      id: principal.sessionId,
      userId: principal.userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
  });
  if (!active) throw new AccountError('UNAUTHENTICATED');
}
