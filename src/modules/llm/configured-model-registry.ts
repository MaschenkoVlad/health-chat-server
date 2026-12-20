import {
  type ChatModel,
  InvalidModelError,
  type ModelCatalog,
  type ModelRegistryPort,
  type SelectedChatModel,
} from '../chat/application/ports/model-registry.port';

/** An already-constructed strategy plus safe catalog metadata. */
export interface ConfiguredModel extends SelectedChatModel {
  readonly metadata: ChatModel;
}

/** Immutable registry assembled once by Nest; lookup does not construct adapters.
 * @remarks Enforces one entry per provider and prefers Groq as the default.
 * @see docs/learning/multi-provider-llm.md
 */
export class ConfiguredModelRegistry implements ModelRegistryPort {
  private readonly entries = new Map<string, ConfiguredModel>();
  private readonly defaultModelId: ChatModel['id'];

  constructor(entries: readonly ConfiguredModel[]) {
    for (const { metadata, ...capabilities } of entries) {
      if (
        metadata.id !== `${metadata.provider}-default` ||
        this.entries.has(metadata.id)
      ) {
        throw new Error(
          'Model registry requires one stable alias per provider.',
        );
      }
      if (typeof capabilities.decisions?.decide !== 'function') {
        throw new Error(
          'Each configured model requires same-provider structured decisions.',
        );
      }
      this.entries.set(metadata.id, {
        metadata: { ...metadata },
        ...capabilities,
      });
    }
    const defaultEntry =
      this.entries.get('groq-default') ?? this.entries.get('gemini-default');
    if (!defaultEntry)
      throw new Error('Model registry requires at least one configured model.');
    this.defaultModelId = defaultEntry.metadata.id;
  }

  /** Returns copies of safe metadata; excludes adapters, settings and credentials. */
  catalog(): ModelCatalog {
    return {
      models: [...this.entries.values()].map(({ metadata }) => ({
        ...metadata,
      })),
      defaultModelId: this.defaultModelId,
    };
  }

  /** Exact lookup; an explicit invalid alias cannot select the default. */
  resolve(modelId?: string): SelectedChatModel {
    const entry = this.entries.get(
      modelId === undefined ? this.defaultModelId : modelId,
    );
    if (!entry) throw new InvalidModelError();
    return entry;
  }
}
