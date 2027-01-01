import type { CallOptions, TextGenerationResult } from './text-generation.port';

/** Semantic operations; provider schemas and SDK options stay in adapters. */
export type DecisionKind = 'classification' | 'review';

/** JSON-serialized untrusted data is separate from privileged instructions. */
export interface StructuredDecisionRequest extends CallOptions {
  readonly kind: DecisionKind;
  readonly systemPrompt: string;
  readonly data: string;
  readonly maxOutputTokens: number;
}

/** Produces complete JSON text (or a policy block), never an assumed valid decision.
 * Application parsers validate syntax, exact keys and enum values again.
 * Bound through MODEL_REGISTRY with the same provider/model as text generation.
 * @see docs/learning/structured-outputs.md
 */
export interface StructuredDecisionPort {
  decide(request: StructuredDecisionRequest): Promise<TextGenerationResult>;
}
