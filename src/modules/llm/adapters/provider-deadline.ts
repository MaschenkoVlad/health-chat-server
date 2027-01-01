import type { CallOptions } from '../../chat/application/ports/text-generation.port';
import { CallScope } from '../../chat/application/call-scope';
import { TextGenerationError } from '../../chat/application/ports/text-generation.error';

function scopeFor(configuredMs: number, options: CallOptions): CallScope {
  return new CallScope(
    Math.floor(Math.min(configuredMs, options.timeoutMs ?? configuredMs)),
    options.signal,
  );
}

/** Bounds standalone SDK calls, disables abandoned local work, releases listeners. */
export async function withProviderDeadline<T>(
  configuredMs: number,
  options: CallOptions,
  operation: (timeoutMs: number, signal: AbortSignal) => PromiseLike<T>,
): Promise<T> {
  const scope = scopeFor(configuredMs, options);
  try {
    return await scope.wait(() => operation(scope.timeoutMs, scope.signal));
  } finally {
    scope.dispose();
  }
}

/** One deadline spans opening and consuming the upstream stream, never per chunk.
 * Pulls one SDK item at a time, caps metadata-only floods, and calls return in finally.
 * Cleanup is requested after abort without awaiting an uncooperative iterator forever;
 * cleanup rejection cannot replace the original outcome. No retries or remote undo.
 */
export async function* withProviderStream<T>(
  configuredMs: number,
  options: CallOptions,
  operation: (
    timeoutMs: number,
    signal: AbortSignal,
  ) => PromiseLike<AsyncIterable<T>>,
): AsyncGenerator<T> {
  const scope = scopeFor(configuredMs, options);
  let iterator: AsyncIterator<T> | undefined;
  let closing = false;
  const close = () => {
    if (!iterator || closing) return;
    closing = true;
    // Cleanup may throw synchronously or reject; neither replaces the turn outcome.
    void Promise.resolve()
      .then(() => iterator?.return?.())
      .catch(() => {});
  };
  try {
    // If opening finishes after abort, still request cleanup of the late iterator.
    const source = await scope.wait(async () => {
      const iterable = await operation(scope.timeoutMs, scope.signal);
      iterator = iterable[Symbol.asyncIterator]();
      if (scope.signal.aborted) {
        close();
        scope.check();
      }
      return iterator;
    });
    let events = 0;
    while (true) {
      const item = await scope.wait(() => source.next());
      if (item.done) return;
      if (++events > 8192) throw new TextGenerationError('invalid_response');
      yield item.value;
    }
  } finally {
    scope.dispose();
    // The original failure/cancellation has precedence over cleanup failures.
    close();
  }
}
