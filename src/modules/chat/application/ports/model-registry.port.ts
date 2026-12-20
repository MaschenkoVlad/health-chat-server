import type { TextGenerationPort } from './text-generation.port';
import type { StructuredDecisionPort } from './structured-decision.port';

/** Runtime DI key for the single application-owned model catalog/resolver. */
export const MODEL_REGISTRY = Symbol('MODEL_REGISTRY');

/** Public metadata only: aliases are never vendor model IDs. */
export interface ChatModel {
  readonly id: 'groq-default' | 'gemini-default';
  readonly provider: 'groq' | 'gemini';
  readonly label: string;
}

/** Configuration snapshot; not an availability or quota probe. */
export interface ModelCatalog {
  readonly models: readonly ChatModel[];
  readonly defaultModelId: ChatModel['id'];
}

/** Both capabilities are bound to the selected provider/model at composition.
 * Budgets are server configuration; they never appear in the public catalog.
 */
export interface SelectedChatModel {
  readonly generator: TextGenerationPort;
  readonly decisions: StructuredDecisionPort;
  readonly timeoutMs: number;
  readonly maxOutputTokens: number;
}

/** Resolves only enabled aliases; never falls back for an explicit unknown ID.
 * @remarks Startup requires a nonempty registry. Only omission uses the default.
 * @see docs/architecture/overview.md
 */
export interface ModelRegistryPort {
  catalog(): ModelCatalog;
  resolve(modelId?: string): SelectedChatModel;
}

/** Invalid or disabled public alias; contains no client-supplied value. */
export class InvalidModelError extends Error {
  constructor() {
    super('The requested model is not enabled.');
    this.name = 'InvalidModelError';
  }
}
