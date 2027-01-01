import {
  TextGenerationError,
  TurnCancelledError,
} from './ports/text-generation.error';

/** One bounded operation, including iterator waits. Parent cancellation is distinct
 * from deadline expiry. dispose releases the timer/listener and aborts SDK work.
 * @see docs/learning/llm-streaming.md
 */
export class CallScope {
  private readonly controller = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly cancel = () =>
    this.controller.abort(new TurnCancelledError());
  readonly signal = this.controller.signal;

  constructor(
    readonly timeoutMs: number,
    private readonly parent?: AbortSignal,
  ) {
    if (parent?.aborted) throw new TurnCancelledError();
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1)
      throw new TextGenerationError('timeout');
    parent?.addEventListener('abort', this.cancel, { once: true });
    this.timer = setTimeout(
      () => this.controller.abort(new TextGenerationError('timeout')),
      timeoutMs,
    );
  }

  check(): void {
    if (this.signal.aborted) {
      const reason: unknown = this.signal.reason;
      throw reason instanceof TextGenerationError
        ? reason
        : new TurnCancelledError();
    }
  }

  /** Races uncooperative SDK/port waits without leaving rejected promises unhandled. */
  async wait<T>(operation: () => PromiseLike<T>): Promise<T> {
    this.check();
    let abort: () => void = () => {};
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => {
        try {
          this.check();
        } catch (error) {
          reject(error instanceof Error ? error : new TurnCancelledError());
        }
      };
      this.signal.addEventListener('abort', abort, { once: true });
    });
    try {
      const result = await Promise.race([operation(), cancelled]);
      this.check();
      return result;
    } finally {
      this.signal.removeEventListener('abort', abort);
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.parent?.removeEventListener('abort', this.cancel);
    this.cancel();
  }
}
