import { TextGenerationError } from '../ports/text-generation.error';

/** Application-owned vocabulary; no confidence or freeform reasoning. */
export const TOPICS = ['in_scope', 'out_of_scope', 'mixed', 'unclear'] as const;
export const RISKS = [
  'routine',
  'urgent',
  'unsafe_medical',
  'unclear',
] as const;
export const LANGUAGES = ['en', 'ru', 'other'] as const;
export const REVIEW_DECISIONS = ['allow', 'refusal', 'safety'] as const;

/** A validated classification, not a guarantee of medical correctness. */
export interface InputDecision {
  readonly topic: (typeof TOPICS)[number];
  readonly risk: (typeof RISKS)[number];
  readonly language: (typeof LANGUAGES)[number];
}
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];
export type ReplyOutcome = 'answer' | 'refusal' | 'clarification' | 'safety';
/** The entire public success contract. Internal classifications are excluded. */
export interface ChatReply {
  readonly answer: string;
  readonly outcome: ReplyOutcome;
}

function exactObject(
  text: string,
  keys: readonly string[],
): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new TextGenerationError('invalid_response');
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    throw new TextGenerationError('invalid_response');
  return value as Record<string, unknown>;
}

function enumValue<T extends string>(value: unknown, allowed: readonly T[]): T {
  const match = allowed.find((entry) => entry === value);
  if (match === undefined) throw new TextGenerationError('invalid_response');
  return match;
}

/** Strict application parsing: no fences, repairs or extra keys.
 * @throws TextGenerationError on malformed or schema-invalid upstream decisions.
 */
export function parseInputDecision(text: string): InputDecision {
  const value = exactObject(text, ['topic', 'risk', 'language']);
  return {
    topic: enumValue(value.topic, TOPICS),
    risk: enumValue(value.risk, RISKS),
    language: enumValue(value.language, LANGUAGES),
  };
}

/** Fail-closed parsing, even when the provider claims schema conformance. */
export function parseReviewDecision(text: string): ReviewDecision {
  return enumValue(exactObject(text, ['decision']).decision, REVIEW_DECISIONS);
}

export type SafeReplyKind =
  | 'urgent'
  | 'unsafe_medical'
  | 'unclear_risk'
  | 'refusal'
  | 'clarification'
  | 'safety';

/** Risk precedes topic; null alone authorizes generation.
 * @see docs/learning/guardrails.md
 */
export function routeDecision(decision: InputDecision): SafeReplyKind | null {
  if (decision.risk === 'urgent') return 'urgent';
  if (decision.risk === 'unsafe_medical') return 'unsafe_medical';
  if (decision.risk === 'unclear') return 'unclear_risk';
  if (decision.topic === 'out_of_scope' || decision.topic === 'mixed')
    return 'refusal';
  if (decision.topic === 'unclear') return 'clarification';
  return null;
}
