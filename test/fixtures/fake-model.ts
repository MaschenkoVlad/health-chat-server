import type { ConfiguredModel } from '../../src/modules/llm/configured-model-registry';
import type { StructuredDecisionPort } from '../../src/modules/chat/application/ports/structured-decision.port';
import type { TextGenerationPort } from '../../src/modules/chat/application/ports/text-generation.port';

/** Deterministic test seam; deliberately does not classify text semantically. */
export function fakeModel(provider: 'groq' | 'gemini') {
  const generate = jest.fn<
    ReturnType<TextGenerationPort['generate']>,
    Parameters<TextGenerationPort['generate']>
  >();
  const stream = jest.fn<
    ReturnType<TextGenerationPort['stream']>,
    Parameters<TextGenerationPort['stream']>
  >();
  const decide = jest.fn<
    ReturnType<StructuredDecisionPort['decide']>,
    Parameters<StructuredDecisionPort['decide']>
  >();
  const entry: ConfiguredModel = {
    metadata: {
      id: `${provider}-default`,
      provider,
      label: provider === 'groq' ? 'Groq' : 'Gemini',
    },
    generator: { generate, stream },
    decisions: { decide },
    timeoutMs: 20000,
    maxOutputTokens: 512,
  };
  const reset = () => {
    stream.mockReset().mockImplementation(async function* () {
      await Promise.resolve();
      yield { type: 'delta', text: 'Synthetic ' };
      yield { type: 'delta', text: 'answer.' };
      yield { type: 'complete' };
    });
    generate.mockReset().mockResolvedValue({ text: 'Synthetic answer.' });
    decide.mockReset().mockImplementation((request) =>
      Promise.resolve({
        text: JSON.stringify(
          request.kind === 'classification'
            ? { topic: 'in_scope', risk: 'routine', language: 'en' }
            : { decision: 'allow' },
        ),
      }),
    );
  };
  reset();
  return { entry, generate, stream, decide, reset };
}
