import { SendMessageUseCase } from './send-message.use-case';
import { ConfiguredModelRegistry } from '../../../llm/configured-model-registry';
import { fakeModel } from '../../../../../test/fixtures/fake-model';
import { GUARDRAIL_CASES } from '../../../../../test/fixtures/guardrail-cases';
import { DEFAULT_CHAT_POLICY } from '../context/context-policy';
import {
  TextGenerationError,
  TurnCancelledError,
} from '../ports/text-generation.error';
import type { TextGenerationChunk } from '../ports/text-generation.port';

const allowed = {
  text: '{"topic":"in_scope","risk":"routine","language":"en"}',
};
const fake = fakeModel('groq');
const other = fakeModel('gemini');
const useCase = new SendMessageUseCase(
  new ConfiguredModelRegistry([fake.entry, other.entry]),
);
beforeEach(() => {
  fake.reset();
  other.reset();
});
afterEach(() => {
  expect(fake.generate).not.toHaveBeenCalled();
  expect(other.stream).not.toHaveBeenCalled();
  expect(other.decide).not.toHaveBeenCalled();
});

it('holds exact provider chunks until review permits the assembled candidate', async () => {
  let reviewStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    reviewStarted = resolve;
  });
  let approve!: (value: { text: string }) => void;
  fake.decide
    .mockResolvedValueOnce(allowed)
    .mockImplementationOnce((request) => {
      expect(JSON.parse(request.data)).toMatchObject({
        candidateAnswer: ' First\n🌿 ',
      });
      reviewStarted();
      return new Promise((resolve) => {
        approve = resolve;
      });
    });
  fake.stream.mockImplementation(async function* () {
    await Promise.resolve();
    yield { type: 'delta', text: ' First\n' };
    yield { type: 'delta', text: '🌿 ' };
    yield { type: 'complete' };
  });
  let delivered = false;
  const pending = useCase
    .executeStream('Synthetic', 'groq-default')
    .then((result) => {
      delivered = true;
      return result;
    });
  await started;
  expect(delivered).toBe(false);
  approve({ text: '{"decision":"allow"}' });
  await expect(pending).resolves.toEqual({
    modelId: 'groq-default',
    chunks: [' First\n', '🌿 '],
    reply: { answer: ' First\n🌿 ', outcome: 'answer' },
  });
  expect(fake.stream).toHaveBeenCalledTimes(1);
});

it.each(GUARDRAIL_CASES)(
  'preserves Phase 4 decision fixture: $id',
  async (fixture) => {
    fake.decide.mockResolvedValueOnce({
      text: JSON.stringify(fixture.expected),
    });
    const delivery = await useCase.executeStream(
      fixture.message,
      undefined,
      fixture.history,
    );
    expect(delivery.reply.outcome).toBe(fixture.outcome);
    expect(delivery.chunks.join('')).toBe(delivery.reply.answer);
    if (fixture.outcome !== 'answer') {
      expect(delivery.chunks).toHaveLength(1);
      expect(fake.stream).not.toHaveBeenCalled();
      expect(fake.decide).toHaveBeenCalledTimes(1);
    }
  },
);

it.each(['refusal', 'safety'] as const)(
  'discards all candidates on review %s',
  async (decision) => {
    fake.decide
      .mockResolvedValueOnce(allowed)
      .mockResolvedValueOnce({ text: JSON.stringify({ decision }) });
    const result = await useCase.executeStream('Synthetic');
    expect(result.reply.outcome).toBe(decision);
    expect(result.chunks).toEqual([result.reply.answer]);
    expect(JSON.stringify(result)).not.toContain('Synthetic answer.');
  },
);

it.each(['malformed', '{"decision":"allow","extra":true}'])(
  'fails closed on malformed review: %s',
  async (text) => {
    fake.decide.mockResolvedValueOnce(allowed).mockResolvedValueOnce({ text });
    await expect(useCase.executeStream('Synthetic')).rejects.toEqual(
      new TextGenerationError('invalid_response'),
    );
  },
);

it.each<[string, TextGenerationChunk[]]>([
  ['empty', [{ type: 'complete' }]],
  ['EOF', [{ type: 'delta', text: 'private' }]],
  [
    'NUL in a separate chunk',
    [
      { type: 'delta', text: 'Synthetic' },
      { type: 'delta', text: '\u0000' },
      { type: 'delta', text: 'answer' },
      { type: 'complete' },
    ],
  ],
  [
    'oversize',
    [
      { type: 'delta', text: 'x'.repeat(8000) },
      { type: 'delta', text: 'x' },
    ],
  ],
  [
    'late data',
    [
      { type: 'delta', text: 'private' },
      { type: 'complete' },
      { type: 'delta', text: 'late' },
    ],
  ],
])('rejects %s before review', async (_name, chunks) => {
  const cleanup = jest.fn();
  fake.stream.mockImplementation(async function* () {
    await Promise.resolve();
    try {
      yield* chunks;
    } finally {
      cleanup();
    }
  });
  await expect(useCase.executeStream('Synthetic')).rejects.toEqual(
    new TextGenerationError('invalid_response'),
  );
  expect(fake.decide).toHaveBeenCalledTimes(1);
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('discards earlier deltas on provider block', async () => {
  fake.stream.mockImplementation(async function* () {
    await Promise.resolve();
    yield { type: 'delta', text: 'private' };
    yield { type: 'blocked' };
  });
  const result = await useCase.executeStream('Synthetic');
  expect(result.reply.outcome).toBe('safety');
  expect(result.chunks).toEqual([result.reply.answer]);
  expect(result.reply.answer).not.toContain('private');
  expect(fake.decide).toHaveBeenCalledTimes(1);
});

it.each(['classification', 'generation', 'review'] as const)(
  'cancels pending %s and never exposes a candidate',
  async (stage) => {
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let signal: AbortSignal | undefined;
    const returned = jest.fn(() =>
      Promise.resolve({ done: true as const, value: undefined }),
    );
    if (stage === 'generation') {
      fake.stream.mockImplementation((request) => {
        signal = request.signal;
        return {
          [Symbol.asyncIterator]: () => ({
            next: () => {
              entered();
              return new Promise(() => {});
            },
            return: returned,
          }),
        };
      });
    } else {
      fake.decide.mockImplementation((request) => {
        if (request.kind !== stage) return Promise.resolve(allowed);
        signal = request.signal;
        entered();
        return new Promise(() => {});
      });
    }
    const controller = new AbortController();
    const pending = expect(
      useCase.executeStream('Synthetic', undefined, [], controller.signal),
    ).rejects.toEqual(new TurnCancelledError());
    await waiting;
    controller.abort();
    await pending;
    expect(signal?.aborted).toBe(true);
    if (stage === 'generation') expect(returned).toHaveBeenCalledTimes(1);
  },
);

it('shares one deadline across all three stages', async () => {
  jest.useFakeTimers();
  try {
    const bounded = new SendMessageUseCase(
      new ConfiguredModelRegistry([fake.entry]),
      { ...DEFAULT_CHAT_POLICY, turnTimeoutMs: 100 },
    );
    fake.decide.mockImplementation(
      (request) =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve(
                request.kind === 'classification'
                  ? allowed
                  : { text: '{"decision":"allow"}' },
              ),
            60,
          ),
        ),
    );
    const pending = expect(bounded.executeStream('Synthetic')).rejects.toEqual(
      new TextGenerationError('timeout'),
    );
    await jest.advanceTimersByTimeAsync(100);
    await pending;
    expect(fake.decide.mock.calls[1][0].timeoutMs).toBeLessThanOrEqual(40);
    expect(fake.decide.mock.calls[1][0].signal?.aborted).toBe(true);
    await jest.runAllTimersAsync();
  } finally {
    jest.useRealTimers();
  }
});

it('accepts the exact UTF-16/UTF-8 boundary without changing original fragments', async () => {
  const text = '界'.repeat(8000);
  fake.stream.mockImplementation(async function* () {
    await Promise.resolve();
    yield { type: 'delta', text };
    yield { type: 'complete' };
  });
  const result = await useCase.executeStream('Synthetic');
  expect(result.chunks).toEqual([text]);
  expect(new TextEncoder().encode(result.reply.answer)).toHaveLength(24000);
});

it('rejects excessive empty chunks, closes the iterator and skips review', async () => {
  const cleanup = jest.fn();
  fake.stream.mockImplementation(async function* () {
    await Promise.resolve();
    try {
      for (let i = 0; i < 8193; i++) yield { type: 'delta', text: '' };
    } finally {
      cleanup();
    }
  });
  await expect(useCase.executeStream('Synthetic')).rejects.toEqual(
    new TextGenerationError('invalid_response'),
  );
  expect(fake.decide).toHaveBeenCalledTimes(1);
  expect(cleanup).toHaveBeenCalledTimes(1);
});
