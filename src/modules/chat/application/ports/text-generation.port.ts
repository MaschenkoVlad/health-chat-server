/** Runtime key for the application-owned outbound port; interfaces are erased.
 * @see src/modules/chat/chat.module.ts
 * @see docs/architecture/overview.md
 */
export const TEXT_GENERATION_PORT = Symbol('TEXT_GENERATION_PORT');

/** Privileged instructions and untrusted user content must remain separate.
 * @see docs/api/chat.md
 */
export interface TextGenerationRequest {
  readonly systemPrompt: string;
  readonly userMessage: string;
}

/** A complete, nonempty answer; provider metadata never crosses this boundary.
 * @see docs/api/chat.md
 */
export interface TextGenerationResult {
  readonly text: string;
}

/** Single-turn text generation owned by Chat, implemented by infrastructure.
 * @remarks Adapters normalize failures to TextGenerationError. No retries or history.
 * @see docs/architecture/overview.md
 */
export interface TextGenerationPort {
  generate(request: TextGenerationRequest): Promise<TextGenerationResult>;
}
