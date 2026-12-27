import type { Principal } from '../../auth/application/auth.ports';
import { SendMessageUseCase } from '../../chat/application/use-cases/send-message.use-case';
import { TurnCancelledError } from '../../chat/application/ports/text-generation.error';
import type { ConversationStore, PrivateMessage } from './conversation.port';

/** Reuses the guest policy pipeline, then commits before making any reviewed delivery available. */
export class SendPrivateMessageUseCase {
  constructor(
    private readonly store: ConversationStore,
    private readonly generation: SendMessageUseCase,
  ) {}
  async execute(
    principal: Principal,
    id: string,
    request: PrivateMessage,
    streaming: boolean,
    signal: AbortSignal,
  ) {
    if (signal.aborted) throw new TurnCancelledError();
    const history = await this.store.snapshot(principal.userId, id, request);
    const delivery = await this.generation.executeReviewed(
      request.message,
      request.modelId,
      history,
      streaming,
      signal,
    );
    if (signal.aborted) throw new TurnCancelledError();
    await this.store.commit(
      principal,
      id,
      request,
      delivery.reply,
      delivery.modelId,
      signal,
    );
    return delivery;
  }
}
