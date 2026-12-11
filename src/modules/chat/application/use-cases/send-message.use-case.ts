import type { ModelRegistryPort } from '../ports/model-registry.port';
import { HEALTH_BEAUTY_SYSTEM_PROMPT } from '../prompts/health-beauty.prompt';
import { PROVIDER_BLOCK_ANSWER } from '../prompts/provider-block.response';

/** Orchestrates one validated message without state, SDKs or HTTP dependencies.
 * @see docs/architecture/overview.md
 */
export class SendMessageUseCase {
  constructor(private readonly models: ModelRegistryPort) {}

  /** Sends trusted policy separately from inbound-validated user text.
   * @throws TextGenerationError propagated unchanged from the outbound port.
   * @throws InvalidModelError before generation for an invalid/disabled alias.
   * @see docs/api/chat.md
   */
  async execute(
    message: string,
    modelId?: string,
  ): Promise<{ answer: string }> {
    const generator = this.models.resolve(modelId);
    const result = await generator.generate({
      systemPrompt: HEALTH_BEAUTY_SYSTEM_PROMPT,
      userMessage: message,
    });
    return {
      answer: 'blocked' in result ? PROVIDER_BLOCK_ANSWER : result.text,
    };
  }
}
