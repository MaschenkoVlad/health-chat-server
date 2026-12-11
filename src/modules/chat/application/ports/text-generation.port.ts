/** Privileged instructions and untrusted user content must remain separate.
 * @see docs/api/chat.md
 */
export interface TextGenerationRequest {
  readonly systemPrompt: string;
  readonly userMessage: string;
}

/** Completed text or an explicitly identified provider policy block.
 * Provider metadata and potentially blocked partial text never cross this boundary.
 * @see docs/api/chat.md
 */
export type TextGenerationResult =
  { readonly text: string } | { readonly blocked: true };

/** Single-turn text generation owned by Chat, implemented by infrastructure.
 * @remarks Adapters normalize failures to TextGenerationError. No retries or history.
 * @see docs/architecture/overview.md
 */
export interface TextGenerationPort {
  generate(request: TextGenerationRequest): Promise<TextGenerationResult>;
}
