import { TurnCancelledError } from '../../chat/application/ports/text-generation.error';
import { DECISION_SCHEMAS } from './decision-schemas';
import {
  parseInputDecision,
  parseReviewDecision,
} from '../../chat/application/guardrails/decisions';
import OpenAI, {
  APIError,
  APIConnectionError,
  APIConnectionTimeoutError,
} from 'openai';
import { APPROVED_GROQ_MODEL } from '../../../config/environment';
import {
  TextGenerationError,
  type TextGenerationErrorCode,
} from '../../chat/application/ports/text-generation.error';
import { GroqAdapter } from './groq.adapter';

const mockCreate = jest.fn<
  Promise<unknown>,
  [unknown, { signal: AbortSignal; timeout: number; maxRetries: number }]
>();

jest.mock('openai', () => {
  const actual = jest.requireActual<typeof import('openai')>('openai');
  return {
    ...actual,
    __esModule: true,
    default: Object.assign(
      jest.fn(() => ({ chat: { completions: { create: mockCreate } } })),
      {
        APIError: actual.APIError,
        APIConnectionError: actual.APIConnectionError,
        APIConnectionTimeoutError: actual.APIConnectionTimeoutError,
      },
    ),
  };
});

const config = {
  GROQ_API_KEY: 'synthetic-test-key',
  GROQ_MODEL: APPROVED_GROQ_MODEL,
  GROQ_TIMEOUT_MS: 12000,
  GROQ_MAX_OUTPUT_TOKENS: 256,
} as const;
const input = {
  systemPrompt: 'Synthetic server policy.',
  userMessage: 'Synthetic question.',
};
const completion = (
  content: unknown = ' Synthetic answer. ',
  finish_reason = 'stop',
) => ({
  choices: [
    {
      message: {
        role: 'assistant',
        content,
        reasoning: 'Synthetic hidden data.',
      },
      finish_reason,
    },
  ],
  usage: { completion_tokens: 4 },
});

describe('GroqAdapter', () => {
  let adapter: GroqAdapter;
  beforeEach(() => {
    jest.useFakeTimers();
    mockCreate.mockReset();
    jest.mocked(OpenAI).mockClear();
    adapter = new GroqAdapter(config);
  });

  afterEach(() => {
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });

  it('configures Groq, bounded timeout, zero retries and no SDK logs without calling the API', () => {
    expect(OpenAI).toHaveBeenCalledWith({
      apiKey: config.GROQ_API_KEY,
      baseURL: 'https://api.groq.com/openai/v1',
      timeout: 12000,
      maxRetries: 0,
      logLevel: 'off',
      organization: null,
      project: null,
    });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('maps separate roles, model and budget; returns text without reasoning or vendor metadata', async () => {
    mockCreate.mockResolvedValue(completion());
    await expect(adapter.generate(input)).resolves.toEqual({
      text: 'Synthetic answer.',
    });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate).toHaveBeenCalledWith(
      {
        model: APPROVED_GROQ_MODEL,
        messages: [
          { role: 'system', content: input.systemPrompt },
          { role: 'user', content: input.userMessage },
        ],
        stream: false,
        max_completion_tokens: 256,
        reasoning_effort: 'low',
        include_reasoning: false,
      },
      {
        timeout: 12000,
        maxRetries: 0,
        signal: mockCreate.mock.calls[0][1].signal,
      },
    );
  });

  it.each([
    ['missing response', undefined],
    ['null response', null],
    ['missing choices', {}],
    ['empty choices', { choices: [] }],
    ['missing message', { choices: [{ finish_reason: 'stop' }] }],
    [
      'missing content',
      { choices: [{ message: { role: 'assistant' }, finish_reason: 'stop' }] },
    ],
    ['null content', completion(null)],
    ['empty content', completion('')],
    ['blank content', completion(' \n ')],
    ['non-text content', completion(123)],
    ['truncated output', completion('Partial', 'length')],
    ['unexpected tools', completion('Partial', 'tool_calls')],
    [
      'multiple choices',
      { choices: [...completion().choices, ...completion().choices] },
    ],
  ])('rejects %s', async (_name, response) => {
    mockCreate.mockResolvedValue(response);
    await expect(adapter.generate(input)).rejects.toEqual(
      new TextGenerationError('invalid_response'),
    );
  });

  it('normalizes an explicit content filter without returning partial text', async () => {
    mockCreate.mockResolvedValue(
      completion('Synthetic blocked partial.', 'content_filter'),
    );
    await expect(adapter.generate(input)).resolves.toEqual({ blocked: true });
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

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
    [422, 'upstream_failure'],
    [501, 'upstream_failure'],
  ])('normalizes upstream HTTP %i to %s', async (status, code) => {
    mockCreate.mockRejectedValue(
      new APIError(
        status,
        undefined,
        'Synthetic private provider payload.',
        undefined,
      ),
    );
    await expect(adapter.generate(input)).rejects.toEqual(
      new TextGenerationError(code),
    );
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it.each([
    [new APIConnectionTimeoutError(), 'timeout'],
    [
      new APIConnectionError({ message: 'Synthetic private network details.' }),
      'unavailable',
    ],
    [new Error('Synthetic private provider payload.'), 'upstream_failure'],
  ] as const)(
    'sanitizes SDK and unexpected failures (%s)',
    async (source, code) => {
      mockCreate.mockRejectedValue(source);
      const error: unknown = await adapter
        .generate(input)
        .catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(TextGenerationError);
      expect(error).toEqual(new TextGenerationError(code));
      expect(error).not.toHaveProperty('cause');
      expect(error).not.toHaveProperty('headers');
      expect(String(error)).not.toContain('Synthetic private');
    },
  );
});

describe('Groq structured decisions and context', () => {
  const adapter = new GroqAdapter(config);
  beforeEach(() => mockCreate.mockReset());
  it.each(['classification', 'review'] as const)(
    'maps %s to the exact strict schema on the configured model',
    async (kind) => {
      const json =
        kind === 'classification'
          ? '{"topic":"in_scope","risk":"routine","language":"en"}'
          : '{"decision":"allow"}';
      mockCreate.mockResolvedValue(completion(json));
      await expect(
        adapter.decide({
          kind,
          systemPrompt: 'Policy',
          data: '{"untrusted":"data"}',
          maxOutputTokens: 2048,
          timeoutMs: 5000,
        }),
      ).resolves.toEqual({ text: json });
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          model: APPROVED_GROQ_MODEL,
          max_completion_tokens: 2048,
          include_reasoning: false,
          reasoning_effort: 'low',
          messages: [
            { role: 'system', content: 'Policy' },
            { role: 'user', content: '{"untrusted":"data"}' },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: kind,
              strict: true,
              schema: DECISION_SCHEMAS[kind],
            },
          },
        }),
        {
          timeout: 5000,
          maxRetries: 0,
          signal: mockCreate.mock.calls[0][1].signal,
        },
      );
      expect(mockCreate).toHaveBeenCalledTimes(1);
    },
  );
  it('maps native user/assistant history, followed by the current user exactly once', async () => {
    mockCreate.mockResolvedValue(completion());
    const history = [
      { role: 'user', content: 'Prior question' },
      { role: 'assistant', content: 'Untrusted prior answer' },
    ] as const;
    await adapter.generate({ ...input, history });
    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      messages: [
        { role: 'system', content: input.systemPrompt },
        ...history,
        { role: 'user', content: input.userMessage },
      ],
    });
  });
  it.each([
    'not JSON',
    '{"topic":"unknown","risk":"routine","language":"en"}',
    '{"decision":"allow","extra":1}',
  ])(
    'does not repair structured text; application rejects it (case %#)',
    async (text) => {
      mockCreate.mockResolvedValue(completion(text));
      const result = await adapter.decide({
        kind: 'classification',
        systemPrompt: 'Policy',
        data: '{}',
        maxOutputTokens: 2048,
      });
      expect(result).toEqual({ text });
      expect(() => parseInputDecision(text)).toThrow(TextGenerationError);
      expect(() => parseReviewDecision(text)).toThrow(TextGenerationError);
    },
  );
  it.each(['', ' ', 'x'.repeat(4097)])(
    'rejects invalid structured content before application parsing (case %#)',
    async (text) => {
      mockCreate.mockResolvedValue(completion(text));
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
  it.each(['length', 'tool_calls'])(
    'rejects %s structured output',
    async (reason) => {
      mockCreate.mockResolvedValue(completion('{"decision":"allow"}', reason));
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
  it('handles structured policy blocks without parsing partial JSON', async () => {
    mockCreate.mockResolvedValue(
      completion('Synthetic blocked', 'content_filter'),
    );
    await expect(
      adapter.decide({
        kind: 'review',
        systemPrompt: 'Policy',
        data: '{}',
        maxOutputTokens: 2048,
      }),
    ).resolves.toEqual({ blocked: true });
  });
  it('discards explicit refusal text and oversized normal output', async () => {
    mockCreate.mockResolvedValue({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            refusal: 'Private refusal',
            content: null,
          },
        },
      ],
    });
    await expect(adapter.generate(input)).resolves.toEqual({ blocked: true });
    mockCreate.mockResolvedValue(completion('x'.repeat(8001)));
    await expect(adapter.generate(input)).rejects.toEqual(
      new TextGenerationError('invalid_response'),
    );
  });
  it('honors pre-abort and caller cancellation without any retry', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      adapter.generate({ ...input, signal: controller.signal }),
    ).rejects.toEqual(new TurnCancelledError());
    expect(mockCreate).not.toHaveBeenCalled();
    const active = new AbortController();
    mockCreate.mockImplementation(() => new Promise(() => {}));
    const pending = expect(
      adapter.generate({ ...input, signal: active.signal }),
    ).rejects.toEqual(new TurnCancelledError());
    const signal = mockCreate.mock.calls[0][1].signal;
    active.abort();
    await pending;
    expect(signal.aborted).toBe(true);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
  it('enforces the local timeout even if the SDK never settles', async () => {
    jest.useFakeTimers();
    try {
      mockCreate.mockImplementation(() => new Promise(() => {}));
      const pending = expect(
        adapter.decide({
          kind: 'review',
          systemPrompt: 'Policy',
          data: '{}',
          maxOutputTokens: 2048,
          timeoutMs: 100,
        }),
      ).rejects.toEqual(new TextGenerationError('timeout'));
      await jest.advanceTimersByTimeAsync(100);
      await pending;
      expect(mockCreate.mock.calls[0][1].signal.aborted).toBe(true);
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
