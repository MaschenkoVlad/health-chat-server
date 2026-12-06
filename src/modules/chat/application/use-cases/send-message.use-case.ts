import type { TextGenerationPort } from '../ports/text-generation.port';
import { HEALTH_BEAUTY_SYSTEM_PROMPT } from '../prompts/health-beauty.prompt';

/** Orchestrates one validated message without state, SDKs or HTTP dependencies.
 * @see docs/architecture/overview.md
 */
export class SendMessageUseCase {
  constructor(private readonly generator: TextGenerationPort) {}

  /** Sends trusted policy separately from inbound-validated user text.
   * @throws TextGenerationError propagated unchanged from the outbound port.
   * @see docs/api/chat.md
   */
  async execute(message: string): Promise<{ answer: string }> {
    const result = await this.generator.generate({
      systemPrompt: HEALTH_BEAUTY_SYSTEM_PROMPT,
      userMessage: message,
    });
    return { answer: result.text };
  }
}
