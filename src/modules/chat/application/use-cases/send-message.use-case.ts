import type { ModelRegistryPort } from '../ports/model-registry.port';
import { TextGenerationError } from '../ports/text-generation.error';
import { HEALTH_BEAUTY_SYSTEM_PROMPT } from '../prompts/health-beauty.prompt';
import { CLASSIFICATION_PROMPT } from '../prompts/classification.prompt';
import { REVIEW_PROMPT } from '../prompts/review.prompt';
import { safeReply } from '../prompts/safe-responses';
import { CHAT_LIMITS, type DialogueTurn } from '../context/dialogue';
import {
  DEFAULT_CHAT_POLICY,
  decisionData,
  selectContext,
  type ChatPolicy,
} from '../context/context-policy';
import {
  parseInputDecision,
  parseReviewDecision,
  routeDecision,
  type ChatReply,
} from '../guardrails/decisions';
import { TurnDeadline } from '../turn-deadline';

/** Stateless classify → generate → review orchestration with one selected provider.
 * No candidate is delivered without a successful review. At most three attempts;
 * early safe decisions need one. No retries, fallback, storage or content logging.
 * @see docs/modules/chat.md
 */
export class SendMessageUseCase {
  constructor(
    private readonly models: ModelRegistryPort,
    private readonly policy: ChatPolicy = DEFAULT_CHAT_POLICY,
  ) {}

  /** Input shape/limits are validated by presentation before selecting context.
   * @throws InvalidModelError, ContextBudgetError before any provider call.
   * @throws TextGenerationError on failed/invalid decisions or exhausted deadline.
   */
  async execute(
    message: string,
    modelId?: string,
    history: readonly DialogueTurn[] = [],
  ): Promise<ChatReply> {
    const deadline = new TurnDeadline(this.policy.turnTimeoutMs);
    const selected = this.models.resolve(modelId);
    if (typeof selected.decisions?.decide !== 'function') {
      throw new TextGenerationError('unavailable');
    }
    const context = selectContext(
      message,
      history,
      this.policy,
      selected.maxOutputTokens,
    );
    const classified = await deadline.run(selected.timeoutMs, (options) =>
      selected.decisions.decide({
        ...options,
        kind: 'classification',
        systemPrompt: CLASSIFICATION_PROMPT,
        data: decisionData(message, context),
        maxOutputTokens: this.policy.decisionOutputTokens,
      }),
    );
    if ('blocked' in classified) return safeReply('safety');
    const decision = parseInputDecision(classified.text);
    const route = routeDecision(decision);
    if (route) return safeReply(route, decision.language);

    const generated = await deadline.run(selected.timeoutMs, (options) =>
      selected.generator.generate({
        ...options,
        systemPrompt: HEALTH_BEAUTY_SYSTEM_PROMPT,
        userMessage: message,
        history: context,
      }),
    );
    if ('blocked' in generated) return safeReply('safety', decision.language);
    if (
      typeof generated.text !== 'string' ||
      !generated.text.trim() ||
      generated.text.length > CHAT_LIMITS.answer
    ) {
      throw new TextGenerationError('invalid_response');
    }
    const candidate = generated.text.trim();
    const reviewed = await deadline.run(selected.timeoutMs, (options) =>
      selected.decisions.decide({
        ...options,
        kind: 'review',
        systemPrompt: REVIEW_PROMPT,
        data: decisionData(message, context, candidate),
        maxOutputTokens: this.policy.reviewOutputTokens,
      }),
    );
    if ('blocked' in reviewed) return safeReply('safety', decision.language);
    const review = parseReviewDecision(reviewed.text);
    return review === 'allow'
      ? { answer: candidate, outcome: 'answer' }
      : safeReply(review, decision.language);
  }
}
