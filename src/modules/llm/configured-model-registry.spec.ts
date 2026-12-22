import { InvalidModelError } from '../chat/application/ports/model-registry.port';
import { ListModelsUseCase } from '../chat/application/use-cases/list-models.use-case';
import {
  ConfiguredModelRegistry,
  type ConfiguredModel,
} from './configured-model-registry';

const groqGenerate = jest.fn();
const geminiGenerate = jest.fn();
const groq: ConfiguredModel = {
  metadata: { id: 'groq-default', provider: 'groq', label: 'Groq' },
  generator: { stream: jest.fn(), generate: groqGenerate },
  decisions: { decide: jest.fn() },
  timeoutMs: 20000,
  maxOutputTokens: 512,
};
const gemini: ConfiguredModel = {
  metadata: { id: 'gemini-default', provider: 'gemini', label: 'Gemini' },
  generator: { stream: jest.fn(), generate: geminiGenerate },
  decisions: { decide: jest.fn() },
  timeoutMs: 20000,
  maxOutputTokens: 512,
};

describe('ConfiguredModelRegistry', () => {
  it('fails startup explicitly if a configured entry lacks structured decisions', () => {
    const invalid = { ...groq, decisions: { ...groq.decisions } };
    Reflect.deleteProperty(invalid.decisions, 'decide');
    expect(() => new ConfiguredModelRegistry([invalid])).toThrow(
      'requires same-provider structured decisions',
    );
  });
  it.each([
    { entries: [groq, gemini], defaultEntry: groq },
    { entries: [gemini, groq], defaultEntry: groq },
    { entries: [groq], defaultEntry: groq },
    { entries: [gemini], defaultEntry: gemini },
  ])(
    'uses the configured default without generation (case %#)',
    ({ entries, defaultEntry }) => {
      const registry = new ConfiguredModelRegistry(entries);
      expect(new ListModelsUseCase(registry).execute()).toEqual({
        models: entries.map((entry) => entry.metadata),
        defaultModelId: defaultEntry.metadata.id,
      });
      expect(registry.resolve().generator).toBe(defaultEntry.generator);
      expect(groqGenerate).not.toHaveBeenCalled();
      expect(geminiGenerate).not.toHaveBeenCalled();
    },
  );

  it('rejects a disabled alias instead of substituting the sole enabled model', () => {
    const registry = new ConfiguredModelRegistry([gemini]);
    expect(() => registry.resolve('groq-default')).toThrow(InvalidModelError);
  });

  it('requires a nonempty registry and one matching alias per provider', () => {
    expect(() => new ConfiguredModelRegistry([])).toThrow('at least one');
    expect(() => new ConfiguredModelRegistry([groq, groq])).toThrow(
      'one stable alias',
    );
    expect(
      () =>
        new ConfiguredModelRegistry([
          { ...groq, metadata: { ...groq.metadata, provider: 'gemini' } },
        ]),
    ).toThrow('one stable alias');
  });

  it('copies metadata on input and output to keep configuration private and stable', () => {
    const entry = { ...groq, metadata: { ...groq.metadata } };
    const registry = new ConfiguredModelRegistry([entry]);
    entry.metadata.label = 'Changed';
    const catalog = registry.catalog();
    Object.assign(catalog.models[0], {
      label: 'Also changed',
      apiKey: 'synthetic',
    });
    expect(registry.catalog()).toEqual({
      models: [groq.metadata],
      defaultModelId: 'groq-default',
    });
  });
});
