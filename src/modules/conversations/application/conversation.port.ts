import type { Principal } from '../../auth/application/auth.ports';
import type { ChatReply } from '../../chat/application/guardrails/decisions';
import type { DialogueTurn } from '../../chat/application/context/dialogue';

export const CONVERSATIONS = Symbol('CONVERSATIONS');
/** Explicit public projections; owner IDs and internal persistence fields never escape. */
export interface ConversationSummary {
  id: string;
  title: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
export interface SavedTurn extends ChatReply {
  clientTurnId: string;
  sequence: number;
  message: string;
  modelId: string;
  createdAt: string;
}
export interface ConversationCursor {
  id: string;
  updatedAt: string;
}
export interface PrivateMessage {
  message: string;
  modelId?: string;
  clientTurnId: string;
  expectedRevision: number;
}

/** One normalized metadata change. The server supplies the account and new chat ID. */
export type ConversationOperation =
  | { operationId: string; kind: 'create'; title: string }
  | {
      operationId: string;
      kind: 'rename';
      conversationId: string;
      expectedRevision: number;
      title: string;
    }
  | {
      operationId: string;
      kind: 'delete';
      conversationId: string;
      expectedRevision: number;
    };

/** Historical success, even after subsequent writes or physical chat deletion. */
export interface ConversationReceipt {
  operationId: string;
  kind: ConversationOperation['kind'];
  conversationId: string;
  appliedRevision: number | null;
}

/** Owner predicates apply to EVERY operation, including nested history queries.
 * Snapshot is consistent; commit locks session and conditionally increments revision with the complete pair.
 */
export interface ConversationStore {
  /**
   * Atomically apply or replay one operation for an active account.
   * A different payload for a committed ID fails before target or revision checks.
   * @see docs/api/conversations.md
   */
  applyOperation(
    principal: Principal,
    operation: ConversationOperation,
  ): Promise<ConversationReceipt>;
  create(principal: Principal, title: string): Promise<ConversationSummary>;
  list(
    ownerId: string,
    cursor?: ConversationCursor,
  ): Promise<{
    items: ConversationSummary[];
    nextCursor: ConversationCursor | null;
  }>;
  load(
    ownerId: string,
    id: string,
    before?: number,
  ): Promise<{
    conversation: ConversationSummary;
    turns: SavedTurn[];
    nextBefore: number | null;
  }>;
  rename(
    principal: Principal,
    id: string,
    title: string,
    expectedRevision: number,
  ): Promise<ConversationSummary>;
  delete(principal: Principal, id: string): Promise<void>;
  snapshot(
    ownerId: string,
    id: string,
    request: PrivateMessage,
  ): Promise<DialogueTurn[]>;
  commit(
    principal: Principal,
    id: string,
    request: PrivateMessage,
    reply: ChatReply,
    modelId: string,
    signal?: AbortSignal,
  ): Promise<void>;
}
