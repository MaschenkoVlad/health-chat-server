import { SendPrivateMessageUseCase } from './send-private-message.use-case';
import type { ConversationStore } from './conversation.port';
import { SendMessageUseCase } from '../../chat/application/use-cases/send-message.use-case';
import type { ModelRegistryPort } from '../../chat/application/ports/model-registry.port';
import { AccountError } from '../../auth/application/account.error';

it('returns no delivery until the persistence port commits; propagates failure without regeneration', async () => {
  const models: ModelRegistryPort = { catalog: jest.fn(), resolve: jest.fn() };
  const generation = new SendMessageUseCase(models);
  const generate = jest.spyOn(generation, 'executeReviewed').mockResolvedValue({
    reply: { answer: 'Synthetic', outcome: 'answer' },
    chunks: ['Synthetic'],
    modelId: 'groq-default',
  });
  const commit = jest
    .fn<
      ReturnType<ConversationStore['commit']>,
      Parameters<ConversationStore['commit']>
    >()
    .mockRejectedValue(new AccountError('CONFLICT'));
  const store: ConversationStore = {
    applyOperation: jest.fn(),
    create: jest.fn(),
    list: jest.fn(),
    load: jest.fn(),
    rename: jest.fn(),
    delete: jest.fn(),
    snapshot: jest
      .fn<
        ReturnType<ConversationStore['snapshot']>,
        Parameters<ConversationStore['snapshot']>
      >()
      .mockResolvedValue([]),
    commit,
  };
  const useCase = new SendPrivateMessageUseCase(store, generation);
  await expect(
    useCase.execute(
      { userId: 'synthetic', sessionId: 'synthetic' },
      'synthetic',
      { message: 'Synthetic', clientTurnId: 'synthetic', expectedRevision: 0 },
      false,
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(generate).toHaveBeenCalledTimes(1);
  expect(commit).toHaveBeenCalledTimes(1);
});
