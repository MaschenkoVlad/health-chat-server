/** Untrusted client context, never verified memory or policy authority. */
export interface DialogueTurn {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

/** Public UTF-16 limits, independent of token budgets. */
export const CHAT_LIMITS = {
  message: 2000,
  answer: 8000,
  historyEntries: 8,
  historyContent: 24000,
} as const;

/** A validated request cannot fit policy/current turn/review reservations. */
export class ContextBudgetError extends Error {
  constructor() {
    super('The current turn cannot fit the configured context budget.');
    this.name = 'ContextBudgetError';
  }
}
