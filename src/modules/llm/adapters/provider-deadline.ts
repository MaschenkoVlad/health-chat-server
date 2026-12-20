import type { CallOptions } from '../../chat/application/ports/text-generation.port';
import { TextGenerationError } from '../../chat/application/ports/text-generation.error';

/** Bounds standalone SDK calls and forwards caller abort, even for a stuck SDK.
 * No retry; timers and listeners are always removed. Local abort is not remote undo.
 */
export async function withProviderDeadline<T>(
  configuredMs: number,
  options: CallOptions,
  operation: (timeoutMs: number, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  // OpenAI 7.65.0 validates request timeouts as integers, including Groq calls.
  const timeoutMs = Math.floor(
    Math.min(configuredMs, options.timeoutMs ?? configuredMs),
  );
  if (
    options.signal?.aborted ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  ) {
    throw new TextGenerationError('timeout');
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  const deadline = new Promise<never>((_resolve, reject) => {
    abort = () => {
      reject(new TextGenerationError('timeout'));
      controller.abort();
    };
    timer = setTimeout(abort, timeoutMs);
    options.signal?.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([
      operation(timeoutMs, controller.signal),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}
