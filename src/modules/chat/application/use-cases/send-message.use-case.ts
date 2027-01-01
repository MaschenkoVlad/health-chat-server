import type { TextGenerationResult } from '../ports/text-generation.port';
import { collectCandidate } from '../review-buffer';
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

/** Reviewed transport-independent delivery; chunks are exposed only after review. */
export interface ReviewedDelivery {
  readonly reply: ChatReply;
  readonly chunks: readonly string[];
  readonly modelId: string;
}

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
    signal?: AbortSignal,
  ): Promise<ChatReply> {
    return (await this.run(message, modelId, history, false, signal)).reply;
  }

  /** Uses one real provider stream, buffers it, then reviews before exposing chunks.
   * Same decisions, context and selected model as JSON. Never emits live candidates.
   */
  async executeStream(
    message: string,
    modelId?: string,
    history: readonly DialogueTurn[] = [],
    signal?: AbortSignal,
  ): Promise<ReviewedDelivery> {
    return this.run(message, modelId, history, true, signal);
  }

  /** Approved delivery used by private persistence before transport starts. */
  executeReviewed(
    message: string,
    modelId: string | undefined,
    history: readonly DialogueTurn[],
    streaming: boolean,
    signal: AbortSignal,
  ): Promise<ReviewedDelivery> {
    return this.run(message, modelId, history, streaming, signal);
  }

  private async run(
    message: string,
    modelId: string | undefined,
    history: readonly DialogueTurn[],
    streaming: boolean,
    signal?: AbortSignal,
  ): Promise<ReviewedDelivery> {
    const deadline = new TurnDeadline(
      this.policy.turnTimeoutMs,
      undefined,
      signal,
    );
    const alias = modelId ?? this.models.catalog().defaultModelId;
    const delivery = (
      reply: ChatReply,
      chunks: readonly string[] = [reply.answer],
    ): ReviewedDelivery => ({ reply, chunks, modelId: alias });
    const selected = this.models.resolve(modelId);
    if (
      typeof selected.decisions?.decide !== 'function' ||
      (streaming && typeof selected.generator?.stream !== 'function')
    ) {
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
    if ('blocked' in classified) return delivery(safeReply('safety'));
    const decision = parseInputDecision(classified.text);
    const route = routeDecision(decision);
    if (route) return delivery(safeReply(route, decision.language));

    const generated: TextGenerationResult & {
      readonly chunks?: readonly string[];
    } = await deadline.run(selected.timeoutMs, (options) => {
      const request = {
        ...options,
        systemPrompt: HEALTH_BEAUTY_SYSTEM_PROMPT,
        userMessage: message,
        history: context,
      };
      return streaming
        ? collectCandidate(selected.generator.stream(request), options.signal)
        : selected.generator.generate(request);
    });
    if ('blocked' in generated)
      return delivery(safeReply('safety', decision.language));
    if (
      typeof generated.text !== 'string' ||
      !generated.text.trim() ||
      generated.text.length > CHAT_LIMITS.answer ||
      generated.text.includes('\u0000')
    ) {
      // Reject text that cannot be persisted before spending a review call.
      throw new TextGenerationError('invalid_response');
    }
    const candidate = streaming ? generated.text : generated.text.trim();
    const reviewed = await deadline.run(selected.timeoutMs, (options) =>
      selected.decisions.decide({
        ...options,
        kind: 'review',
        systemPrompt: REVIEW_PROMPT,
        data: decisionData(message, context, candidate),
        maxOutputTokens: this.policy.reviewOutputTokens,
      }),
    );
    if ('blocked' in reviewed)
      return delivery(safeReply('safety', decision.language));
    const review = parseReviewDecision(reviewed.text);
    return review === 'allow'
      ? delivery(
          { answer: candidate, outcome: 'answer' },
          generated.chunks ?? [candidate],
        )
      : delivery(safeReply(review, decision.language));
  }
}
