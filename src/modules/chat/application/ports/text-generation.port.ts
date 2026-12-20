import type { DialogueTurn } from '../context/dialogue';

/** Remaining local time and cancellation; adapters also enforce their own timeout. */
export interface CallOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** Privileged instructions and untrusted user content must remain separate.
 * @see docs/api/chat.md
 */
export interface TextGenerationRequest extends CallOptions {
  readonly systemPrompt: string;
  readonly userMessage: string;
  readonly history?: readonly DialogueTurn[];
}

/** Completed text or an explicitly identified provider policy block.
 * Provider metadata and potentially blocked partial text never cross this boundary.
 * @see docs/api/chat.md
 */
export type TextGenerationResult =
  { readonly text: string } | { readonly blocked: true };

/** Stateless text generation owned by Chat, implemented by infrastructure.
 * @remarks Adapters normalize failures to TextGenerationError. No retries or memory.
 * @see docs/architecture/overview.md
 */
export interface TextGenerationPort {
  generate(request: TextGenerationRequest): Promise<TextGenerationResult>;
}
