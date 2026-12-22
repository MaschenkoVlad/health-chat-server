import {
  APPROVED_GEMINI_MODEL,
  APPROVED_GROQ_MODEL,
} from '../../../config/environment';
import { GroqAdapter } from './groq.adapter';
import { GeminiAdapter } from './gemini.adapter';
import { DECISION_SCHEMAS } from './decision-schemas';
import { TextGenerationError } from '../../chat/application/ports/text-generation.error';

/** Exercises the installed SDK serializers with in-memory fetch, never a network. */
describe.each(['groq', 'gemini'] as const)(
  '%s installed SDK wire contract',
  (provider) => {
    let fetchMock: jest.SpyInstance<
      ReturnType<typeof fetch>,
      Parameters<typeof fetch>
    >;
    beforeEach(() => {
      fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('Unexpected fetch'));
    });
    afterEach(() => fetchMock.mockRestore());
    const makeAdapter = () =>
      provider === 'groq'
        ? new GroqAdapter({
            GROQ_API_KEY: 'synthetic-key',
            GROQ_MODEL: APPROVED_GROQ_MODEL,
            GROQ_TIMEOUT_MS: 1000,
            GROQ_MAX_OUTPUT_TOKENS: 512,
          })
        : new GeminiAdapter({
            GEMINI_API_KEY: 'synthetic-key',
            GEMINI_MODEL: APPROVED_GEMINI_MODEL,
            GEMINI_TIMEOUT_MS: 1000,
            GEMINI_MAX_OUTPUT_TOKENS: 512,
          });
    it('serializes native schemas with hidden reasoning disabled', async () => {
      const text = '{"decision":"allow"}';
      const response =
        provider === 'groq'
          ? {
              choices: [
                {
                  message: { role: 'assistant', content: text },
                  finish_reason: 'stop',
                },
              ],
            }
          : {
              candidates: [
                {
                  content: { role: 'model', parts: [{ text }] },
                  finishReason: 'STOP',
                },
              ],
            };
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify(response), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await expect(
        makeAdapter().decide({
          kind: 'review',
          systemPrompt: 'Synthetic policy',
          data: '{"candidateAnswer":"Synthetic"}',
          maxOutputTokens: 2048,
          timeoutMs: 999.75,
        }),
      ).resolves.toEqual({ text });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [input, init] = fetchMock.mock.calls[0];
      const body: unknown = JSON.parse(await new Request(input, init).text());
      if (provider === 'groq') {
        expect(body).toMatchObject({
          response_format: {
            type: 'json_schema',
            json_schema: { strict: true, schema: DECISION_SCHEMAS.review },
          },
          include_reasoning: false,
          max_completion_tokens: 2048,
        });
      } else {
        expect(body).toMatchObject({
          generationConfig: {
            responseMimeType: 'application/json',
            responseJsonSchema: DECISION_SCHEMAS.review,
            maxOutputTokens: 2048,
            thinkingConfig: {
              includeThoughts: false,
              thinkingLevel: 'MINIMAL',
            },
          },
        });
      }
    });
    it('consumes actual SDK streaming parsers with in-memory SSE and one request', async () => {
      const items =
        provider === 'groq'
          ? [
              {
                choices: [
                  {
                    index: 0,
                    delta: { role: 'assistant', content: 'Synthetic ' },
                    finish_reason: null,
                  },
                ],
              },
              {
                choices: [
                  {
                    index: 0,
                    delta: { content: 'answer.' },
                    finish_reason: 'stop',
                  },
                ],
              },
            ]
          : [
              {
                candidates: [
                  {
                    index: 0,
                    content: { role: 'model', parts: [{ text: 'Synthetic ' }] },
                  },
                ],
              },
              {
                candidates: [
                  {
                    index: 0,
                    content: { role: 'model', parts: [{ text: 'answer.' }] },
                    finishReason: 'STOP',
                  },
                ],
              },
            ];
      const wire =
        items.map((item) => `data: ${JSON.stringify(item)}\n\n`).join('') +
        (provider === 'groq' ? 'data: [DONE]\n\n' : '');
      fetchMock.mockResolvedValue(
        new Response(wire, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );
      const chunks = [];
      for await (const chunk of makeAdapter().stream({
        systemPrompt: 'Synthetic policy',
        userMessage: 'Synthetic question',
      }))
        chunks.push(chunk);
      expect(chunks).toEqual([
        { type: 'delta', text: 'Synthetic ' },
        { type: 'delta', text: 'answer.' },
        { type: 'complete' },
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [input, init] = fetchMock.mock.calls[0];
      const request = new Request(input, init);
      const body: unknown = JSON.parse(await request.text());
      if (provider === 'groq') {
        expect(request.url).toBe(
          'https://api.groq.com/openai/v1/chat/completions',
        );
        expect(body).toMatchObject({ stream: true, include_reasoning: false });
      } else {
        expect(request.url).toContain(':streamGenerateContent?alt=sse');
        expect(body).toMatchObject({
          systemInstruction: { parts: [{ text: 'Synthetic policy' }] },
          generationConfig: { maxOutputTokens: 512 },
        });
      }
    });
    it('actually makes one HTTP attempt on 429, including installed SDK retry handling', async () => {
      fetchMock.mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                message: 'Synthetic private failure',
                code: 429,
                status: 'RESOURCE_EXHAUSTED',
              },
            }),
            { status: 429, headers: { 'Content-Type': 'application/json' } },
          ),
        ),
      );
      await expect(
        makeAdapter().decide({
          kind: 'classification',
          systemPrompt: 'Synthetic policy',
          data: '{}',
          maxOutputTokens: 2048,
        }),
      ).rejects.toEqual(new TextGenerationError('rate_limit'));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  },
);
