import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../infrastructure/database/database.service';
import { Prisma } from '../../../infrastructure/database/generated/client';
import type {
  IdentityStore,
  Principal,
  SessionIdentity,
} from '../application/auth.ports';
import { AccountError } from '../application/account.error';

const publicUser = { id: true, email: true } as const;

/** PostgreSQL uniqueness handles registration races; session row locks serialize lifecycle changes. */
@Injectable()
export class PrismaIdentityStore implements IdentityStore {
  constructor(private readonly db: DatabaseService) {}
  async register(
    email: string,
    passwordHash: string,
    digest: string,
    expiresAt: Date,
  ): Promise<SessionIdentity> {
    try {
      return await this.db.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email, passwordHash },
          select: publicUser,
        });
        const session = await tx.session.create({
          data: {
            userId: user.id,
            expiresAt,
            credentials: { create: { digest, expiresAt } },
          },
        });
        return { user, sessionId: session.id, expiresAt };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new AccountError('REGISTRATION_CONFLICT');
      throw error;
    }
  }
  findLogin(email: string) {
    return this.db.user.findUnique({
      where: { email },
      select: { ...publicUser, passwordHash: true },
    });
  }
  async openSession(
    userId: string,
    digest: string,
    expiresAt: Date,
  ): Promise<SessionIdentity> {
    const session = await this.db.session.create({
      data: {
        userId,
        expiresAt,
        credentials: { create: { digest, expiresAt } },
      },
      include: { user: { select: publicUser } },
    });
    return { user: session.user, sessionId: session.id, expiresAt };
  }
  async active(principal: Principal) {
    const session = await this.db.session.findFirst({
      where: {
        id: principal.sessionId,
        userId: principal.userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { user: { select: publicUser } },
    });
    return session?.user ?? null;
  }
  async rotate(
    digest: string,
    replacement: string,
  ): Promise<SessionIdentity | null> {
    return this.db.$transaction(async (tx) => {
      const initial = await tx.refreshCredential.findUnique({
        where: { digest },
      });
      if (!initial) return null;
      await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${initial.sessionId}::uuid FOR UPDATE`;
      const credential = await tx.refreshCredential.findUnique({
        where: { digest },
      });
      const session = await tx.session.findUnique({
        where: { id: initial.sessionId },
        include: { user: { select: publicUser } },
      });
      const now = new Date();
      if (
        !credential ||
        !session ||
        session.revokedAt ||
        session.expiresAt <= now
      )
        return null;
      if (credential.consumedAt) {
        await tx.session.update({
          where: { id: session.id },
          data: { revokedAt: now },
        });
        // Return a rejection value, not an exception: throwing here rolls revocation back.
        return null;
      }
      if (credential.expiresAt <= now) return null;
      await tx.refreshCredential.update({
        where: { digest },
        data: { consumedAt: now },
      });
      await tx.refreshCredential.create({
        data: {
          digest: replacement,
          sessionId: session.id,
          expiresAt: session.expiresAt,
        },
      });
      return {
        user: session.user,
        sessionId: session.id,
        expiresAt: session.expiresAt,
      };
    });
  }
  async logout(digest: string): Promise<void> {
    await this.db.$transaction(async (tx) => {
      const credential = await tx.refreshCredential.findUnique({
        where: { digest },
      });
      if (!credential) return;
      await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${credential.sessionId}::uuid FOR UPDATE`;
      await tx.session.updateMany({
        where: { id: credential.sessionId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
  }
}
