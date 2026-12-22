import { ApiError, type GenerateContentParameters } from '@google/genai';
import OpenAI, { APIUserAbortError } from 'openai';
import { GeminiAdapter } from './gemini.adapter';
import { GroqAdapter } from './groq.adapter';
import {
  APPROVED_GEMINI_MODEL,
  APPROVED_GROQ_MODEL,
} from '../../../config/environment';
import {
  TextGenerationError,
  TurnCancelledError,
} from '../../chat/application/ports/text-generation.error';
import type { TextGenerationChunk } from '../../chat/application/ports/text-generation.port';

const mockGemini = jest.fn<Promise<unknown>, [GenerateContentParameters]>();
const mockGroq = jest.fn<
  Promise<unknown>,
  [unknown, { signal: AbortSignal; timeout: number; maxRetries: number }]
>();
jest.mock('@google/genai', () => ({
  ...jest.requireActual<object>('@google/genai'),
  GoogleGenAI: jest.fn(() => ({
    models: { generateContentStream: mockGemini },
  })),
}));
jest.mock('openai', () => {
  const actual = jest.requireActual<typeof import('openai')>('openai');
  return {
    ...actual,
    __esModule: true,
    default: Object.assign(
      jest.fn(() => ({ chat: { completions: { create: mockGroq } } })),
      actual.default,
    ),
  };
});

async function collect(source: AsyncIterable<TextGenerationChunk>) {
  const result: TextGenerationChunk[] = [];
  for await (const chunk of source) result.push(chunk);
  return result;
}

const input = {
  systemPrompt: 'Synthetic policy',
  userMessage: 'Synthetic question',
  history: [
    { role: 'user', content: 'Prior' },
    { role: 'assistant', content: 'Prior answer' },
  ] as const,
};

describe.each(['gemini', 'groq'] as const)('%s provider stream', (provider) => {
  const adapter =
    provider === 'gemini'
      ? new GeminiAdapter({
          GEMINI_API_KEY: 'synthetic',
          GEMINI_MODEL: APPROVED_GEMINI_MODEL,
          GEMINI_TIMEOUT_MS: 1000,
          GEMINI_MAX_OUTPUT_TOKENS: 512,
        })
      : new GroqAdapter({
          GROQ_API_KEY: 'synthetic',
          GROQ_MODEL: APPROVED_GROQ_MODEL,
          GROQ_TIMEOUT_MS: 1000,
          GROQ_MAX_OUTPUT_TOKENS: 512,
        });
  const mock = provider === 'gemini' ? mockGemini : mockGroq;
  const chunk = (text?: string, finish?: string): unknown =>
    provider === 'gemini'
      ? {
          candidates: [
            {
              index: 0,
              content: {
                role: 'model',
                parts: text === undefined ? [] : [{ text }],
              },
              ...(finish ? { finishReason: finish } : {}),
            },
          ],
        }
      : {
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                ...(text === undefined ? {} : { content: text }),
              },
              finish_reason: finish ?? null,
            },
          ],
        };
  const stop = provider === 'gemini' ? 'STOP' : 'stop';
  let cleanup: jest.Mock;
  beforeEach(() => {
    mockGemini.mockReset();
    mockGroq.mockReset();
    cleanup = jest.fn();
  });
  const source = (items: unknown[], error?: Error) => {
    mock.mockResolvedValue(
      (async function* () {
        await Promise.resolve();
        try {
          for (const item of items) yield item;
          if (error) throw error;
        } finally {
          cleanup();
        }
      })(),
    );
  };
  const signal = () =>
    provider === 'gemini'
      ? mockGemini.mock.calls[0][0].config?.abortSignal
      : mockGroq.mock.calls[0][1].signal;

  it('maps ordered fragments, native roles, model and bounded SDK options', async () => {
    source([chunk(' Привет\n'), chunk('🌿 '), chunk(undefined, stop)]);
    await expect(collect(adapter.stream(input))).resolves.toEqual([
      { type: 'delta', text: ' Привет\n' },
      { type: 'delta', text: '🌿 ' },
      { type: 'complete' },
    ]);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(signal()?.aborted).toBe(true);
    if (provider === 'gemini') {
      expect(mockGemini).toHaveBeenCalledWith(
        expect.objectContaining({
          model: APPROVED_GEMINI_MODEL,
          contents: [
            { role: 'user', parts: [{ text: 'Prior' }] },
            { role: 'model', parts: [{ text: 'Prior answer' }] },
            { role: 'user', parts: [{ text: input.userMessage }] },
          ],
          config: expect.objectContaining({
            systemInstruction: input.systemPrompt,
            automaticContinuation: false,
            maxOutputTokens: 512,
            httpOptions: { timeout: 1000, retryOptions: { attempts: 1 } },
          }) as unknown,
        }),
      );
    } else {
      expect(mockGroq).toHaveBeenCalledWith(
        expect.objectContaining({
          model: APPROVED_GROQ_MODEL,
          stream: true,
          include_reasoning: false,
          messages: [
            { role: 'system', content: input.systemPrompt },
            ...input.history,
            { role: 'user', content: input.userMessage },
          ],
          max_completion_tokens: 512,
        }),
        { timeout: 1000, maxRetries: 0, signal: signal() },
      );
    }
  });
  it.each([
    'missing finish',
    'truncated',
    'no text',
    'oversize',
    'duplicate finish',
    'unexpected tools',
  ])('rejects %s', async (kind) => {
    source(
      kind === 'missing finish'
        ? [chunk('partial')]
        : kind === 'truncated'
          ? [chunk('partial', provider === 'gemini' ? 'MAX_TOKENS' : 'length')]
          : kind === 'no text'
            ? [chunk(' ', stop)]
            : kind === 'oversize'
              ? [chunk('x'.repeat(8001), stop)]
              : kind === 'duplicate finish'
                ? [chunk('text', stop), chunk('late', stop)]
                : [
                    provider === 'gemini'
                      ? {
                          candidates: [
                            { content: { parts: [{ functionCall: {} }] } },
                          ],
                        }
                      : {
                          choices: [
                            {
                              index: 0,
                              delta: { tool_calls: [{}] },
                              finish_reason: 'tool_calls',
                            },
                          ],
                        },
                  ],
    );
    await expect(collect(adapter.stream(input))).rejects.toEqual(
      new TextGenerationError('invalid_response'),
    );
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
  it('reports a policy block without returning text from the blocked chunk', async () => {
    source([
      chunk('earlier'),
      chunk('private', provider === 'gemini' ? 'SAFETY' : 'content_filter'),
    ]);
    await expect(collect(adapter.stream(input))).resolves.toEqual([
      { type: 'delta', text: 'earlier' },
      { type: 'blocked' },
    ]);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
  it.each([429, 503, 504])(
    'maps HTTP %i while iterating without retry',
    async (status) => {
      source(
        [chunk('private')],
        provider === 'gemini'
          ? new ApiError({ status, message: 'private' })
          : new OpenAI.APIError(status, undefined, 'private', undefined),
      );
      await expect(collect(adapter.stream(input))).rejects.toEqual(
        new TextGenerationError(
          status === 429
            ? 'rate_limit'
            : status === 504
              ? 'timeout'
              : 'unavailable',
        ),
      );
      expect(mock).toHaveBeenCalledTimes(1);
      expect(cleanup).toHaveBeenCalledTimes(1);
    },
  );
  it('aborts SDK and returns iterator when the consumer stops early', async () => {
    source([chunk('first'), chunk('unused', stop)]);
    for await (const part of adapter.stream(input)) {
      expect(part.type).toBe('delta');
      break;
    }
    expect(signal()?.aborted).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
  it('normalizes SDK AbortError as cancellation, never provider failure/timeout', async () => {
    source(
      [chunk('private')],
      provider === 'gemini'
        ? new DOMException('private', 'AbortError')
        : new APIUserAbortError(),
    );
    await expect(collect(adapter.stream(input))).rejects.toEqual(
      new TurnCancelledError(),
    );
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
  it('does not open the SDK stream when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      collect(adapter.stream({ ...input, signal: controller.signal })),
    ).rejects.toEqual(new TurnCancelledError());
    expect(mock).not.toHaveBeenCalled();
  });
  it('closes an SDK iterator that opens after cancellation', async () => {
    let opened!: (value: unknown) => void;
    mock.mockImplementation(
      () =>
        new Promise((resolve) => {
          opened = resolve;
        }),
    );
    const controller = new AbortController();
    const pending = expect(
      collect(adapter.stream({ ...input, signal: controller.signal })),
    ).rejects.toEqual(new TurnCancelledError());
    controller.abort();
    await pending;
    const returned = jest.fn(() =>
      Promise.resolve({ done: true as const, value: undefined }),
    );
    opened({
      [Symbol.asyncIterator]: () => ({ next: jest.fn(), return: returned }),
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(returned).toHaveBeenCalledTimes(1);
  });
  it.each(['cancel', 'deadline'] as const)(
    'releases a stuck iterator on %s',
    async (reason) => {
      jest.useFakeTimers();
      try {
        let entered!: () => void;
        const waiting = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const iterator = {
          next: jest.fn(() => {
            entered();
            return new Promise<IteratorResult<unknown>>(() => {});
          }),
          return: jest.fn(() =>
            Promise.resolve({ done: true as const, value: undefined }),
          ),
        };
        mock.mockResolvedValue({ [Symbol.asyncIterator]: () => iterator });
        const controller = new AbortController();
        const check = expect(
          collect(adapter.stream({ ...input, signal: controller.signal })),
        ).rejects.toEqual(
          reason === 'cancel'
            ? new TurnCancelledError()
            : new TextGenerationError('timeout'),
        );
        await waiting;
        if (reason === 'cancel') controller.abort();
        else await jest.advanceTimersByTimeAsync(1000);
        await check;
        expect(iterator.return).toHaveBeenCalledTimes(1);
        expect(signal()?.aborted).toBe(true);
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    },
  );
});
