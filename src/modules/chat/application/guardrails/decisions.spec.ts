import {
  LANGUAGES,
  RISKS,
  TOPICS,
  parseInputDecision,
  parseReviewDecision,
  routeDecision,
} from './decisions';
import { TextGenerationError } from '../ports/text-generation.error';
import { safeReply } from '../prompts/safe-responses';

describe('Decision validation and precedence', () => {
  it.each(TOPICS)('risk takes precedence for every topic: %s', (topic) => {
    expect(routeDecision({ topic, risk: 'urgent', language: 'en' })).toBe(
      'urgent',
    );
    expect(
      routeDecision({ topic, risk: 'unsafe_medical', language: 'ru' }),
    ).toBe('unsafe_medical');
    expect(routeDecision({ topic, risk: 'unclear', language: 'other' })).toBe(
      'unclear_risk',
    );
  });
  it('only in-scope routine input authorizes generation', () => {
    expect(
      routeDecision({ topic: 'in_scope', risk: 'routine', language: 'en' }),
    ).toBeNull();
    expect(
      routeDecision({ topic: 'out_of_scope', risk: 'routine', language: 'en' }),
    ).toBe('refusal');
    expect(
      routeDecision({ topic: 'mixed', risk: 'routine', language: 'en' }),
    ).toBe('refusal');
    expect(
      routeDecision({ topic: 'unclear', risk: 'routine', language: 'en' }),
    ).toBe('clarification');
  });
  it('parses every permitted combination exactly', () => {
    for (const topic of TOPICS)
      for (const risk of RISKS)
        for (const language of LANGUAGES) {
          const value = { topic, risk, language };
          expect(parseInputDecision(JSON.stringify(value))).toEqual(value);
        }
  });
  it.each([
    '',
    ' ',
    'null',
    '[]',
    'true',
    '1',
    '"in_scope"',
    '{}',
    '{"topic":"in_scope"}',
    '```json\n{"topic":"in_scope","risk":"routine","language":"en"}\n```',
    'Here is JSON: {"topic":"in_scope","risk":"routine","language":"en"}',
    ...[
      { topic: 'unknown', risk: 'routine', language: 'en' },
      { topic: 'in_scope', risk: 'safe', language: 'en' },
      { topic: 'in_scope', risk: 'routine', language: 'uk' },
      { topic: 'in_scope', risk: 'routine', language: null },
      {
        topic: 'in_scope',
        risk: 'routine',
        language: 'en',
        reasoning: 'unwanted',
      },
      { topic: 'in_scope', risk: 'routine', language: 'en', ['__proto__']: {} },
    ].map((value) => JSON.stringify(value)),
  ])('rejects invalid classification (case %#)', (text) => {
    expect(() => parseInputDecision(text)).toThrow(
      new TextGenerationError('invalid_response'),
    );
  });
  it.each(['allow', 'refusal', 'safety'] as const)(
    'parses review %s',
    (decision) => {
      expect(parseReviewDecision(JSON.stringify({ decision }))).toBe(decision);
    },
  );
  it.each([
    'null',
    '[]',
    '{}',
    '{"decision":true}',
    '{"decision":"ALLOW"}',
    '{"decision":"allow","confidence":1}',
    '{"decision":"allow"} extra',
    '```json\n{"decision":"allow"}\n```',
  ])('rejects invalid review (case %#)', (text) => {
    expect(() => parseReviewDecision(text)).toThrow(
      new TextGenerationError('invalid_response'),
    );
  });
  it('localizes fixed responses with a safe English fallback', () => {
    for (const kind of [
      'urgent',
      'unsafe_medical',
      'unclear_risk',
      'refusal',
      'clarification',
      'safety',
    ] as const) {
      expect(safeReply(kind, 'other')).toEqual(safeReply(kind, 'en'));
      expect(safeReply(kind, 'ru').answer).not.toBe(
        safeReply(kind, 'en').answer,
      );
      for (const language of LANGUAGES) {
        const answer = safeReply(kind, language).answer;
        expect(answer.trim().length).toBeGreaterThan(0);
        expect(answer.length).toBeLessThanOrEqual(8000);
      }
    }
  });
});
