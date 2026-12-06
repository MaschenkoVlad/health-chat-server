/** Stable application categories, independent of SDK errors and HTTP status codes.
 * @see docs/api/chat.md
 */
export type TextGenerationErrorCode =
  | 'rate_limit'
  | 'timeout'
  | 'unavailable'
  | 'invalid_response'
  | 'upstream_failure';

/** Sanitized failure: never retain provider messages, response bodies or causes.
 * @see docs/api/chat.md
 */
export class TextGenerationError extends Error {
  constructor(readonly code: TextGenerationErrorCode) {
    super(`Text generation failed: ${code}.`);
    this.name = 'TextGenerationError';
  }
}
