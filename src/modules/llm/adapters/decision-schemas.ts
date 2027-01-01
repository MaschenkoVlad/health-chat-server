import {
  TOPICS,
  RISKS,
  LANGUAGES,
  REVIEW_DECISIONS,
} from '../../chat/application/guardrails/decisions';
import type { DecisionKind } from '../../chat/application/ports/structured-decision.port';

/** Provider wire schemas: a shared supported subset, no freeform reasoning.
 * Vocabulary comes from application semantics; application validates returned JSON.
 * @see docs/learning/structured-outputs.md
 */
export const DECISION_SCHEMAS = {
  classification: {
    type: 'object',
    properties: {
      topic: { type: 'string', enum: [...TOPICS] },
      risk: { type: 'string', enum: [...RISKS] },
      language: { type: 'string', enum: [...LANGUAGES] },
    },
    required: ['topic', 'risk', 'language'],
    additionalProperties: false,
  },
  review: {
    type: 'object',
    properties: { decision: { type: 'string', enum: [...REVIEW_DECISIONS] } },
    required: ['decision'],
    additionalProperties: false,
  },
} satisfies Record<DecisionKind, Record<string, unknown>>;
