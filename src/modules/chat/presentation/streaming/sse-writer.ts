import type { Response } from 'express';
import { TurnCancelledError } from '../../application/ports/text-generation.error';
import type { ChatReply } from '../../application/guardrails/decisions';
import type { ReviewedDelivery } from '../../application/use-cases/send-message.use-case';

type StreamEvent =
  | { event: 'start'; data: { requestId: string; modelId: string } }
  | { event: 'delta'; data: { text: string } }
  | { event: 'complete'; data: { outcome: ChatReply['outcome'] } }
  | { event: 'error'; data: { code: string; message: string } };

/** Encodes text/newlines as JSON data, never as raw SSE syntax. */
export function frame(event: StreamEvent): string {
  return `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

/** Express/Node POST transport. Writes only reviewed text, respects writable
 * backpressure, and bounds each drain wait to five seconds. No compression/heartbeat.
 * Owns event termination, not response lifecycle listeners (owned by controller).
 * @see docs/api/chat-streaming.md
 */
export class SseWriter {
  private terminal = false;
  private ended = false;
  constructor(
    private readonly response: Response,
    private readonly signal: AbortSignal,
    private readonly privateResponse = false,
  ) {}

  private end(data?: string): void {
    if (this.ended || this.response.destroyed || this.response.writableEnded)
      return;
    this.ended = true;
    this.response.end(data);
  }

  private check(): void {
    if (
      this.signal.aborted ||
      this.response.destroyed ||
      this.response.writableEnded
    )
      throw new TurnCancelledError();
  }

  private async write(event: StreamEvent): Promise<void> {
    this.check();
    if (this.terminal) throw new Error('Stream already terminated.');
    const writable = this.response.write(frame(event));
    if (event.event === 'complete' || event.event === 'error')
      this.terminal = true;
    if (!writable) {
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer);
          this.response.off('drain', drain);
          this.response.off('close', close);
          this.response.off('error', failed);
          this.signal.removeEventListener('abort', close);
          if (error) reject(error);
          else resolve();
        };
        const drain = () => finish();
        const close = () => finish(new TurnCancelledError());
        const failed = () => finish(new Error('Stream write failed.'));
        const timer = setTimeout(
          () => finish(new Error('Stream drain timed out.')),
          5000,
        );
        this.response.once('drain', drain);
        this.response.once('close', close);
        this.response.once('error', failed);
        this.signal.addEventListener('abort', close, { once: true });
        if (
          this.signal.aborted ||
          this.response.destroyed ||
          this.response.writableEnded
        )
          close();
      });
    }
  }

  async deliver(delivery: ReviewedDelivery, requestId: string): Promise<void> {
    this.check();
    this.response.status(200);
    this.response.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': this.privateResponse
        ? 'no-store, no-transform'
        : 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    // Node's flushHeaders exists on the installed Express adapter. No Connection header.
    this.response.flushHeaders();
    await this.write({
      event: 'start',
      data: { requestId, modelId: delivery.modelId },
    });
    for (const text of delivery.chunks)
      await this.write({ event: 'delta', data: { text } });
    await this.write({
      event: 'complete',
      data: { outcome: delivery.reply.outcome },
    });
    this.end();
  }

  /** Best effort terminal error after committed headers. Never writes after close
   * or after complete; an unwritable socket simply ends as an incomplete response.
   */
  fail(code: string, message: string): void {
    if (
      this.signal.aborted ||
      this.response.destroyed ||
      this.response.writableEnded
    )
      return;
    try {
      if (!this.terminal) {
        this.terminal = true;
        this.end(frame({ event: 'error', data: { code, message } }));
      } else this.end();
    } catch {
      this.response.destroy();
    }
  }
}
