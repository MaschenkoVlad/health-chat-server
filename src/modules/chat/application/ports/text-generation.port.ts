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

/** Internal unreviewed chunks. A complete marker requires provider finish metadata;
 * EOF alone is never success. Blocked discards all earlier deltas.
 */
export type TextGenerationChunk =
  | { readonly type: 'delta'; readonly text: string }
  | { readonly type: 'complete' }
  | { readonly type: 'blocked' };

/** Stateless text generation owned by Chat, implemented by infrastructure.
 * @remarks Adapters normalize failures to TextGenerationError. No retries or memory.
 * @see docs/architecture/overview.md
 */
export interface TextGenerationPort {
  /** Caller must consume once, bound/retain text for review, and close on failure.
   * Adapters abort their SDK transport and return its iterator in finally.
   * @see docs/learning/llm-streaming.md
   */
  stream(request: TextGenerationRequest): AsyncIterable<TextGenerationChunk>;
  generate(request: TextGenerationRequest): Promise<TextGenerationResult>;
}
