import { CLASSIFICATION_PROMPT } from '../prompts/classification.prompt';
import { HEALTH_BEAUTY_SYSTEM_PROMPT } from '../prompts/health-beauty.prompt';
import { REVIEW_PROMPT } from '../prompts/review.prompt';
import { CHAT_LIMITS, ContextBudgetError, type DialogueTurn } from './dialogue';

/** Server-only budgets; estimates include output reservations, not reported usage. */
export interface ChatPolicy {
  readonly turnTimeoutMs: number;
  readonly contextBudget: number;
  readonly decisionOutputTokens: number;
  readonly reviewOutputTokens: number;
}
export const DEFAULT_CHAT_POLICY: ChatPolicy = {
  turnTimeoutMs: 60000,
  contextBudget: 65536,
  decisionOutputTokens: 2048,
  reviewOutputTokens: 2048,
};

/** Adapter schemas must remain below this UTF-8 size; tested at the boundary. */
export const DECISION_SCHEMA_RESERVATION = 1024;
const FRAMING_RESERVATION = 1024;

/** Serializes data without interpolating it into any privileged instruction. */
export function decisionData(
  message: string,
  history: readonly DialogueTurn[],
  candidate?: string,
): string {
  return JSON.stringify({
    history,
    currentMessage: message,
    ...(candidate === undefined ? {} : { candidateAnswer: candidate }),
  });
}

/** One UTF-8 byte per estimated token plus explicit framing/schema headroom.
 * This is a conservative budgeting heuristic, not a tokenizer or reported usage.
 * Review reserves six JSON bytes per candidate UTF-16 unit, including escapes.
 * @see docs/learning/context-management.md
 */
export function estimateCalls(
  message: string,
  history: readonly DialogueTurn[],
  policy: ChatPolicy,
  generationOutputTokens: number,
): Readonly<Record<'classification' | 'generation' | 'review', number>> {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  const serialized = decisionData(message, history);
  return {
    classification:
      bytes(JSON.stringify(CLASSIFICATION_PROMPT)) +
      bytes(serialized) +
      FRAMING_RESERVATION +
      DECISION_SCHEMA_RESERVATION +
      policy.decisionOutputTokens,
    generation:
      bytes(JSON.stringify(HEALTH_BEAUTY_SYSTEM_PROMPT)) +
      bytes(JSON.stringify([...history, { role: 'user', content: message }])) +
      FRAMING_RESERVATION +
      generationOutputTokens,
    review:
      bytes(JSON.stringify(REVIEW_PROMPT)) +
      bytes(decisionData(message, history, '')) +
      6 * CHAT_LIMITS.answer +
      FRAMING_RESERVATION +
      DECISION_SCHEMA_RESERVATION +
      policy.reviewOutputTokens,
  };
}

/** Keeps the newest complete pairs that fit every call, without mutating input.
 * Inbound validation must enforce history shape/limits before this policy runs.
 * Current input and prompts are never truncated; an impossible fixed cost is 400.
 */
export function selectContext(
  message: string,
  history: readonly DialogueTurn[],
  policy: ChatPolicy,
  generationOutputTokens: number,
): readonly DialogueTurn[] {
  for (let start = 0; start <= history.length; start += 2) {
    const selected = history.slice(start);
    if (
      Object.values(
        estimateCalls(message, selected, policy, generationOutputTokens),
      ).every((estimate) => estimate <= policy.contextBudget)
    ) {
      return selected.map((turn) => ({ ...turn }));
    }
  }
  throw new ContextBudgetError();
}
