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

const mockCreate = jest.fn<Promise<unknown>, [unknown]>();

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
    mockCreate.mockReset();
    jest.mocked(OpenAI).mockClear();
    adapter = new GroqAdapter(config);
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
    expect(mockCreate).toHaveBeenCalledWith({
      model: APPROVED_GROQ_MODEL,
      messages: [
        { role: 'system', content: input.systemPrompt },
        { role: 'user', content: input.userMessage },
      ],
      stream: false,
      max_completion_tokens: 256,
      reasoning_effort: 'low',
      include_reasoning: false,
    });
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
