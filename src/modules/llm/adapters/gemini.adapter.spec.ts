import { TurnCancelledError } from '../../chat/application/ports/text-generation.error';
import { DECISION_SCHEMAS } from './decision-schemas';
import {
  parseInputDecision,
  parseReviewDecision,
} from '../../chat/application/guardrails/decisions';
import {
  ApiError,
  type GenerateContentParameters,
  GoogleGenAI,
  ThinkingLevel,
} from '@google/genai';
import { APPROVED_GEMINI_MODEL } from '../../../config/environment';
import {
  TextGenerationError,
  type TextGenerationErrorCode,
} from '../../chat/application/ports/text-generation.error';
import { GeminiAdapter } from './gemini.adapter';

const mockGenerate = jest.fn<Promise<unknown>, [GenerateContentParameters]>();
jest.mock('@google/genai', () => {
  const actual =
    jest.requireActual<typeof import('@google/genai')>('@google/genai');
  return {
    ...actual,
    GoogleGenAI: jest.fn(() => ({ models: { generateContent: mockGenerate } })),
  };
});

const config = {
  GEMINI_API_KEY: 'synthetic-test-key',
  GEMINI_MODEL: APPROVED_GEMINI_MODEL,
  GEMINI_TIMEOUT_MS: 12000,
  GEMINI_MAX_OUTPUT_TOKENS: 256,
} as const;
const input = {
  systemPrompt: 'Synthetic server policy.',
  userMessage: 'Synthetic question.',
};
const candidate = (
  parts: unknown = [{ text: ' Synthetic answer. ' }],
  finishReason = 'STOP',
) => ({ content: { role: 'model', parts }, finishReason });
const completion = (parts?: unknown, finishReason?: string) => ({
  candidates: [candidate(parts, finishReason)],
});

describe('GeminiAdapter', () => {
  let adapter: GeminiAdapter;
  beforeEach(() => {
    jest.useFakeTimers();
    mockGenerate.mockReset();
    jest.mocked(GoogleGenAI).mockClear();
    adapter = new GeminiAdapter(config);
  });
  afterEach(() => {
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it('configures a fixed Developer API endpoint, timeout and one attempt without I/O', () => {
    expect(GoogleGenAI).toHaveBeenCalledWith({
      apiKey: config.GEMINI_API_KEY,
      vertexai: false,
      httpOptions: {
        baseUrl: 'https://generativelanguage.googleapis.com',
        apiVersion: 'v1beta',
        timeout: 12000,
        retryOptions: { attempts: 1 },
      },
    });
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('maps policy/user content, output/thinking limits and abort; returns final text only', async () => {
    mockGenerate.mockResolvedValue({
      ...completion([
        { text: 'Synthetic hidden thought.', thought: true },
        { text: ' Synthetic ', thoughtSignature: 'synthetic-signature' },
        { text: 'answer. ' },
      ]),
      usageMetadata: { totalTokenCount: 99 },
    });
    await expect(adapter.generate(input)).resolves.toEqual({
      text: 'Synthetic answer.',
    });
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    const abortSignal = mockGenerate.mock.calls[0]?.[0].config?.abortSignal;
    expect(abortSignal).toBeInstanceOf(AbortSignal);
    expect(mockGenerate).toHaveBeenCalledWith({
      model: APPROVED_GEMINI_MODEL,
      contents: [{ role: 'user', parts: [{ text: input.userMessage }] }],
      config: {
        automaticContinuation: false,
        systemInstruction: input.systemPrompt,
        maxOutputTokens: 256,
        httpOptions: { timeout: 12000, retryOptions: { attempts: 1 } },
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.MINIMAL,
          includeThoughts: false,
        },
        abortSignal,
      },
    });
  });

  it.each(['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT'])(
    'returns a block for explicit prompt policy %s',
    async (blockReason) => {
      mockGenerate.mockResolvedValue({ promptFeedback: { blockReason } });
      await expect(adapter.generate(input)).resolves.toEqual({ blocked: true });
      expect(mockGenerate).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'RECITATION'])(
    'discards partial content for explicit response policy %s',
    async (reason) => {
      mockGenerate.mockResolvedValue(
        completion([{ text: 'Synthetic blocked text.' }], reason),
      );
      await expect(adapter.generate(input)).resolves.toEqual({ blocked: true });
      expect(mockGenerate).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    undefined,
    null,
    {},
    { candidates: [] },
    { candidates: [null] },
    { candidates: [candidate(), candidate()] },
    { candidates: [{ finishReason: 'STOP' }] },
    {
      candidates: [
        {
          ...candidate(),
          content: { role: 'user', parts: [{ text: 'Wrong role.' }] },
        },
      ],
    },
    completion([]),
    completion([null]),
    completion([{ text: '' }]),
    completion([{ text: ' \n ' }]),
    completion([{ text: 123 }]),
    completion([{ text: 'Thought only', thought: true }]),
    completion([{ functionCall: { name: 'unrequested' } }]),
    completion([{ text: 'Partial', inlineData: { data: 'synthetic' } }]),
    completion([{ text: 'Partial' }], 'MAX_TOKENS'),
    completion([{ text: 'Unknown reason' }], 'OTHER'),
    { promptFeedback: { blockReason: 'OTHER' } },
    {
      ...completion(),
      promptFeedback: { blockReason: 'UNKNOWN_FUTURE_REASON' },
    },
  ])(
    'rejects malformed, partial or ambiguous output (case %#)',
    async (response) => {
      mockGenerate.mockResolvedValue(response);
      await expect(adapter.generate(input)).rejects.toEqual(
        new TextGenerationError('invalid_response'),
      );
    },
  );

  it.each<[number, TextGenerationErrorCode]>([
    [429, 'rate_limit'],
    [408, 'timeout'],
    [504, 'timeout'],
    [500, 'unavailable'],
    [502, 'unavailable'],
    [503, 'unavailable'],
    [400, 'upstream_failure'],
    [401, 'upstream_failure'],
    [403, 'upstream_failure'],
    [404, 'upstream_failure'],
    [501, 'upstream_failure'],
  ])('sanitizes HTTP %i to %s without retries', async (status, code) => {
    mockGenerate.mockRejectedValue(
      new ApiError({ status, message: 'Synthetic private payload.' }),
    );
    const error: unknown = await adapter
      .generate(input)
      .catch((failure: unknown) => failure);
    expect(error).toEqual(new TextGenerationError(code));
    expect(error).not.toHaveProperty('cause');
    expect(error).not.toHaveProperty('status');
    expect(String(error)).not.toContain('private');
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });

  it.each([
    [new DOMException('Synthetic private timeout', 'TimeoutError'), 'timeout'],
    [new TypeError('Synthetic private network failure'), 'unavailable'],
    [new SyntaxError('Synthetic private malformed JSON'), 'invalid_response'],
    [new Error('Synthetic private unknown failure'), 'upstream_failure'],
  ] as const)(
    'sanitizes transport/unknown failures (case %#)',
    async (source, code) => {
      mockGenerate.mockRejectedValue(source);
      await expect(adapter.generate(input)).rejects.toEqual(
        new TextGenerationError(code),
      );
    },
  );

  it('enforces the deadline even if the SDK never settles and aborts its request', async () => {
    let signal: AbortSignal | undefined;
    mockGenerate.mockImplementation((parameters) => {
      signal = parameters.config?.abortSignal;
      return new Promise(() => {});
    });
    const outcome = expect(adapter.generate(input)).rejects.toEqual(
      new TextGenerationError('timeout'),
    );
    expect(signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(12000);
    await outcome;
    expect(signal?.aborted).toBe(true);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });
});

describe('Gemini structured decisions and context', () => {
  const adapter = new GeminiAdapter(config);
  beforeEach(() => mockGenerate.mockReset());
  it.each(['classification', 'review'] as const)(
    'maps %s schema through installed generateContent options',
    async (kind) => {
      const json =
        kind === 'classification'
          ? '{"topic":"in_scope","risk":"routine","language":"ru"}'
          : '{"decision":"allow"}';
      mockGenerate.mockResolvedValue(completion([{ text: json }]));
      await expect(
        adapter.decide({
          kind,
          systemPrompt: 'Policy',
          data: '{"untrusted":"data"}',
          maxOutputTokens: 2048,
          timeoutMs: 5000,
        }),
      ).resolves.toEqual({ text: json });
      expect(mockGenerate).toHaveBeenCalledWith({
        model: APPROVED_GEMINI_MODEL,
        contents: [{ role: 'user', parts: [{ text: '{"untrusted":"data"}' }] }],
        config: {
          automaticContinuation: false,
          systemInstruction: 'Policy',
          maxOutputTokens: 2048,
          responseMimeType: 'application/json',
          responseJsonSchema: DECISION_SCHEMAS[kind],
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.MINIMAL,
            includeThoughts: false,
          },
          httpOptions: { timeout: 5000, retryOptions: { attempts: 1 } },
          abortSignal: mockGenerate.mock.calls[0][0].config?.abortSignal,
        },
      });
      expect(mockGenerate).toHaveBeenCalledTimes(1);
    },
  );
  it('converts assistant to model and ends with the current user, never a prefill', async () => {
    mockGenerate.mockResolvedValue(completion());
    await adapter.generate({
      ...input,
      history: [
        { role: 'user', content: 'Prior question' },
        { role: 'assistant', content: 'Untrusted prior answer' },
      ],
    });
    expect(mockGenerate.mock.calls[0][0].contents).toEqual([
      { role: 'user', parts: [{ text: 'Prior question' }] },
      { role: 'model', parts: [{ text: 'Untrusted prior answer' }] },
      { role: 'user', parts: [{ text: input.userMessage }] },
    ]);
  });
  it.each([
    'not JSON',
    '{"topic":"unknown","risk":"routine","language":"en"}',
    '{"decision":"allow","extra":1}',
  ])(
    'application rejects invalid structured text without repairs (case %#)',
    async (text) => {
      mockGenerate.mockResolvedValue(completion([{ text }]));
      await expect(
        adapter.decide({
          kind: 'classification',
          systemPrompt: 'Policy',
          data: '{}',
          maxOutputTokens: 2048,
        }),
      ).resolves.toEqual({ text });
      expect(() => parseInputDecision(text)).toThrow(TextGenerationError);
      expect(() => parseReviewDecision(text)).toThrow(TextGenerationError);
    },
  );
  it.each(['', ' ', 'x'.repeat(4097)])(
    'rejects invalid structured content (case %#)',
    async (text) => {
      mockGenerate.mockResolvedValue(completion([{ text }]));
      await expect(
        adapter.decide({
          kind: 'review',
          systemPrompt: 'Policy',
          data: '{}',
          maxOutputTokens: 2048,
        }),
      ).rejects.toEqual(new TextGenerationError('invalid_response'));
    },
  );
  it('does not accept truncated structured JSON or oversized normal text', async () => {
    mockGenerate.mockResolvedValue(
      completion([{ text: '{"decision":"allow"}' }], 'MAX_TOKENS'),
    );
    await expect(
      adapter.decide({
        kind: 'review',
        systemPrompt: 'Policy',
        data: '{}',
        maxOutputTokens: 2048,
      }),
    ).rejects.toEqual(new TextGenerationError('invalid_response'));
    mockGenerate.mockResolvedValue(completion([{ text: 'x'.repeat(8001) }]));
    await expect(adapter.generate(input)).rejects.toEqual(
      new TextGenerationError('invalid_response'),
    );
  });
  it('handles structured blocks without parsing partial JSON', async () => {
    mockGenerate.mockResolvedValue(
      completion([{ text: 'Private partial JSON' }], 'SAFETY'),
    );
    await expect(
      adapter.decide({
        kind: 'classification',
        systemPrompt: 'Policy',
        data: '{}',
        maxOutputTokens: 2048,
      }),
    ).resolves.toEqual({ blocked: true });
  });
  it('honors pre-abort and propagates caller cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      adapter.generate({ ...input, signal: controller.signal }),
    ).rejects.toEqual(new TurnCancelledError());
    expect(mockGenerate).not.toHaveBeenCalled();
    const active = new AbortController();
    mockGenerate.mockImplementation(() => new Promise(() => {}));
    const pending = expect(
      adapter.decide({
        kind: 'review',
        systemPrompt: 'Policy',
        data: '{}',
        maxOutputTokens: 2048,
        signal: active.signal,
      }),
    ).rejects.toEqual(new TurnCancelledError());
    const signal = mockGenerate.mock.calls[0][0].config?.abortSignal;
    active.abort();
    await pending;
    expect(signal?.aborted).toBe(true);
    expect(mockGenerate).toHaveBeenCalledTimes(1);
  });
});
