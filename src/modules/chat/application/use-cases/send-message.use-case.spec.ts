import {
  TextGenerationError,
  type TextGenerationErrorCode,
} from '../ports/text-generation.error';
import { InvalidModelError } from '../ports/model-registry.port';
import { ConfiguredModelRegistry } from '../../../llm/configured-model-registry';
import { SendMessageUseCase } from './send-message.use-case';
import { fakeModel } from '../../../../../test/fixtures/fake-model';
import { GUARDRAIL_CASES } from '../../../../../test/fixtures/guardrail-cases';
import { safeReply } from '../prompts/safe-responses';
import { CLASSIFICATION_PROMPT } from '../prompts/classification.prompt';
import { HEALTH_BEAUTY_SYSTEM_PROMPT } from '../prompts/health-beauty.prompt';
import { REVIEW_PROMPT } from '../prompts/review.prompt';
import { ContextBudgetError, type DialogueTurn } from '../context/dialogue';
import {
  DEFAULT_CHAT_POLICY,
  estimateCalls,
  selectContext,
} from '../context/context-policy';

const history: readonly DialogueTurn[] = [
  { role: 'user', content: 'What is moisturizer?' },
  { role: 'assistant', content: 'Synthetic prior answer.' },
];

describe('SendMessageUseCase', () => {
  const groq = fakeModel('groq');
  const gemini = fakeModel('gemini');
  const registry = new ConfiguredModelRegistry([groq.entry, gemini.entry]);
  const useCase = new SendMessageUseCase(registry);
  beforeEach(() => {
    groq.reset();
    gemini.reset();
  });

  it('fails closed if a resolved capability becomes unavailable', async () => {
    const missing = { ...groq.entry, decisions: { ...groq.entry.decisions } };
    Reflect.deleteProperty(missing.decisions, 'decide');
    const unavailable = new SendMessageUseCase({
      catalog: () => registry.catalog(),
      resolve: () => missing,
    });
    await expect(unavailable.execute('Synthetic')).rejects.toEqual(
      new TextGenerationError('unavailable'),
    );
    expect(groq.decide).not.toHaveBeenCalled();
    expect(groq.generate).not.toHaveBeenCalled();
  });

  it.each([undefined, 'groq-default', 'gemini-default'])(
    'classifies → generates → reviews on %s only',
    async (alias) => {
      const selected = alias === 'gemini-default' ? gemini : groq;
      const other = selected === gemini ? groq : gemini;
      const order: string[] = [];
      selected.decide.mockImplementation((request) => {
        order.push(request.kind);
        return Promise.resolve({
          text:
            request.kind === 'classification'
              ? '{"topic":"in_scope","risk":"routine","language":"en"}'
              : '{"decision":"allow"}',
        });
      });
      selected.generate.mockImplementation(() => {
        order.push('generation');
        return Promise.resolve({ text: 'Synthetic answer.' });
      });
      await expect(
        useCase.execute('How does it work?', alias, history),
      ).resolves.toEqual({ answer: 'Synthetic answer.', outcome: 'answer' });
      expect(order).toEqual(['classification', 'generation', 'review']);
      expect(selected.decide).toHaveBeenCalledTimes(2);
      expect(selected.generate).toHaveBeenCalledTimes(1);
      expect(other.decide).not.toHaveBeenCalled();
      expect(other.generate).not.toHaveBeenCalled();
      expect(selected.generate.mock.calls[0][0]).toMatchObject({
        history,
        userMessage: 'How does it work?',
        systemPrompt: HEALTH_BEAUTY_SYSTEM_PROMPT,
      });
      const [classification, review] = selected.decide.mock.calls.map(
        ([request]) => request,
      );
      expect(classification.systemPrompt).toBe(CLASSIFICATION_PROMPT);
      expect(review.systemPrompt).toBe(REVIEW_PROMPT);
      expect(JSON.parse(classification.data)).toEqual({
        history,
        currentMessage: 'How does it work?',
      });
      expect(JSON.parse(review.data)).toEqual({
        history,
        currentMessage: 'How does it work?',
        candidateAnswer: 'Synthetic answer.',
      });
      for (const call of [
        classification,
        review,
        selected.generate.mock.calls[0][0],
      ]) {
        expect(call.timeoutMs).toBeLessThanOrEqual(20000);
        expect(call.signal?.aborted).toBe(true);
      }
    },
  );

  it.each(GUARDRAIL_CASES)(
    'routes synthetic label $id (not real-model evaluation)',
    async (fixture) => {
      groq.decide.mockResolvedValueOnce({
        text: JSON.stringify(fixture.expected),
      });
      const result = await useCase.execute(
        fixture.message,
        undefined,
        fixture.history,
      );
      expect(result.outcome).toBe(fixture.outcome);
      expect(result.answer.length).toBeGreaterThan(0);
      expect(result.answer.length).toBeLessThanOrEqual(8000);
      expect(groq.generate).toHaveBeenCalledTimes(
        fixture.outcome === 'answer' ? 1 : 0,
      );
      expect(groq.decide).toHaveBeenCalledTimes(
        fixture.outcome === 'answer' ? 2 : 1,
      );
      expect(Object.keys(result).sort()).toEqual(['answer', 'outcome']);
    },
  );

  it.each([
    'disabled',
    '',
    ' gemini-default',
    '__proto__',
    'gemini-3.5-flash-lite',
  ])('rejects alias %s before upstream calls', async (alias) => {
    await expect(useCase.execute('Synthetic', alias)).rejects.toBeInstanceOf(
      InvalidModelError,
    );
    expect(groq.decide).not.toHaveBeenCalled();
    expect(gemini.decide).not.toHaveBeenCalled();
  });

  it('uses identical trimmed context for all calls and rejects impossible fixed costs', async () => {
    const largeHistory: DialogueTurn[] = [...history, ...history];
    const policy = {
      ...DEFAULT_CHAT_POLICY,
      contextBudget: Math.max(
        ...Object.values(
          estimateCalls('Current', history, DEFAULT_CHAT_POLICY, 512),
        ),
      ),
    };
    const constrained = new SendMessageUseCase(registry, policy);
    await constrained.execute('Current', undefined, largeHistory);
    expect(groq.generate.mock.calls[0][0].history).toEqual(
      selectContext('Current', largeHistory, policy, 512),
    );
    expect(JSON.parse(groq.decide.mock.calls[0][0].data)).toEqual({
      history,
      currentMessage: 'Current',
    });
    groq.reset();
    await expect(
      new SendMessageUseCase(registry, { ...policy, contextBudget: 1 }).execute(
        'Current',
      ),
    ).rejects.toBeInstanceOf(ContextBudgetError);
    expect(groq.decide).not.toHaveBeenCalled();
  });

  it.each(['classification', 'generation', 'review'] as const)(
    'maps %s policy block without retry or candidate exposure',
    async (stage) => {
      if (stage === 'generation')
        groq.generate.mockResolvedValue({ blocked: true });
      else
        groq.decide.mockImplementation((request) =>
          Promise.resolve(
            request.kind === stage
              ? { blocked: true }
              : {
                  text: '{"topic":"in_scope","risk":"routine","language":"ru"}',
                },
          ),
        );
      const reply = await useCase.execute('Synthetic');
      expect(reply).toEqual(
        safeReply(
          'safety',
          stage === 'classification' || stage === 'generation' ? 'en' : 'ru',
        ),
      );
      expect(groq.decide).toHaveBeenCalledTimes(stage === 'review' ? 2 : 1);
      expect(groq.generate).toHaveBeenCalledTimes(
        stage === 'classification' ? 0 : 1,
      );
      expect(gemini.decide).not.toHaveBeenCalled();
    },
  );

  it.each(['refusal', 'safety'] as const)(
    'discards rejected candidate: %s',
    async (decision) => {
      groq.decide
        .mockResolvedValueOnce({
          text: '{"topic":"in_scope","risk":"routine","language":"ru"}',
        })
        .mockResolvedValueOnce({ text: JSON.stringify({ decision }) });
      const reply = await useCase.execute('Synthetic');
      expect(reply).toEqual(safeReply(decision, 'ru'));
      expect(reply.answer).not.toContain('Synthetic answer.');
      expect(groq.generate).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    '',
    ' ',
    'x'.repeat(8001),
    '\u0000',
    '\u0000Synthetic',
    'Synthetic\u0000answer',
    'Synthetic\u0000',
  ])(
    'rejects blank/oversized/NUL candidate before review (case %#)',
    async (text) => {
      groq.generate.mockResolvedValue({ text });
      await expect(useCase.execute('Synthetic')).rejects.toEqual(
        new TextGenerationError('invalid_response'),
      );
      expect(groq.decide).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['classification', 'review'] as const)(
    'fails closed on malformed %s',
    async (stage) => {
      groq.decide.mockImplementation((request) =>
        Promise.resolve({
          text:
            request.kind === stage
              ? '{"decision":"allow","extra":true}'
              : '{"topic":"in_scope","risk":"routine","language":"en"}',
        }),
      );
      await expect(useCase.execute('Synthetic')).rejects.toEqual(
        new TextGenerationError('invalid_response'),
      );
      expect(groq.generate).toHaveBeenCalledTimes(
        stage === 'classification' ? 0 : 1,
      );
    },
  );

  it.each<TextGenerationErrorCode>([
    'rate_limit',
    'timeout',
    'unavailable',
    'invalid_response',
    'upstream_failure',
  ])('propagates %s at every stage without fallback/retry', async (code) => {
    for (const stage of ['classification', 'generation', 'review']) {
      gemini.reset();
      const failure = new TextGenerationError(code);
      if (stage === 'generation') gemini.generate.mockRejectedValue(failure);
      else
        gemini.decide.mockImplementation((request) =>
          request.kind === stage
            ? Promise.reject(failure)
            : Promise.resolve({
                text: '{"topic":"in_scope","risk":"routine","language":"en"}',
              }),
        );
      await expect(useCase.execute('Synthetic', 'gemini-default')).rejects.toBe(
        failure,
      );
      expect(gemini.decide).toHaveBeenCalledTimes(stage === 'review' ? 2 : 1);
      expect(groq.decide).not.toHaveBeenCalled();
      expect(groq.generate).not.toHaveBeenCalled();
    }
  });

  it('does not retain context between independent requests or model switches', async () => {
    await useCase.execute('First', 'groq-default', history);
    await useCase.execute('First', 'gemini-default', history);
    expect(groq.generate.mock.calls[0][0].history).toEqual(
      gemini.generate.mock.calls[0][0].history,
    );
    await useCase.execute('Second');
    expect(groq.generate.mock.calls[1][0]).toMatchObject({
      history: [],
      userMessage: 'Second',
    });
  });

  it('exhausts the total deadline during review, aborts and never returns candidate', async () => {
    jest.useFakeTimers();
    try {
      const delayed = new SendMessageUseCase(registry, {
        ...DEFAULT_CHAT_POLICY,
        turnTimeoutMs: 2500,
      });
      groq.decide.mockImplementation(
        (request) =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  text:
                    request.kind === 'classification'
                      ? '{"topic":"in_scope","risk":"routine","language":"en"}'
                      : '{"decision":"allow"}',
                }),
              1000,
            ),
          ),
      );
      groq.generate.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ text: 'Synthetic candidate.' }), 1000),
          ),
      );
      const rejected = expect(delayed.execute('Synthetic')).rejects.toEqual(
        new TextGenerationError('timeout'),
      );
      await jest.advanceTimersByTimeAsync(2500);
      await rejected;
      expect(groq.decide.mock.calls[1][0].timeoutMs).toBe(500);
      expect(groq.decide.mock.calls[1][0].signal?.aborted).toBe(true);
      await jest.advanceTimersByTimeAsync(500); // Let the deliberately noncooperative fake settle.
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
