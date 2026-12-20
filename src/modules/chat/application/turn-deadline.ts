import { TextGenerationError } from './ports/text-generation.error';
import type { CallOptions } from './ports/text-generation.port';

/** One monotonic deadline for a turn. Each call receives only remaining time.
 * Races even a noncooperative port, aborts on completion/failure, releases timers.
 * Local abort does not guarantee upstream cancellation or zero billing.
 * @see docs/learning/guardrails.md
 */
export class TurnDeadline {
  private readonly expiresAt: number;
  constructor(
    timeoutMs: number,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.expiresAt = this.now() + timeoutMs;
  }

  async run<T>(
    perCallMs: number,
    operation: (options: Required<CallOptions>) => Promise<T>,
  ): Promise<T> {
    // Provider SDKs require integer milliseconds; floor never extends the deadline.
    const timeoutMs = Math.floor(
      Math.min(perCallMs, this.expiresAt - this.now()),
    );
    if (timeoutMs <= 0) throw new TextGenerationError('timeout');
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new TextGenerationError('timeout'));
        controller.abort();
      }, timeoutMs);
    });
    try {
      const result = await Promise.race([
        operation({ timeoutMs, signal: controller.signal }),
        deadline,
      ]);
      if (this.now() >= this.expiresAt)
        throw new TextGenerationError('timeout');
      return result;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
}
