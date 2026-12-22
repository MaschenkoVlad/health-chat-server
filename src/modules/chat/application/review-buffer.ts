import { CHAT_LIMITS } from './context/dialogue';
import {
  TextGenerationError,
  TurnCancelledError,
} from './ports/text-generation.error';
import type { TextGenerationChunk } from './ports/text-generation.port';

/** At most 8,000 UTF-16 units / 24,000 UTF-8 bytes and 8,000 nonempty chunks.
 * Retains exact boundaries, assembles once for review; review/delivery see identical
 * text. EOF requires a terminal marker. Cancellation clears retained data and calls
 * iterator.return even when next is stuck. Cleanup never waits indefinitely.
 */
export async function collectCandidate(
  source: AsyncIterable<TextGenerationChunk>,
  signal: AbortSignal,
) {
  const chunks: string[] = [];
  const iterator = source[Symbol.asyncIterator]();
  let units = 0;
  let bytes = 0;
  let events = 0;
  let terminal: 'complete' | 'blocked' | undefined;
  const encoder = new TextEncoder();
  try {
    while (true) {
      if (signal.aborted) throw new TurnCancelledError();
      let abort: () => void = () => {};
      const cancelled = new Promise<never>((_resolve, reject) => {
        abort = () => {
          chunks.length = 0;
          reject(new TurnCancelledError());
        };
        signal.addEventListener('abort', abort, { once: true });
      });
      let item: IteratorResult<TextGenerationChunk>;
      try {
        item = await Promise.race([iterator.next(), cancelled]);
      } finally {
        signal.removeEventListener('abort', abort);
      }
      if (signal.aborted) throw new TurnCancelledError();
      if (item.done) break;
      if (++events > 8192) throw new TextGenerationError('invalid_response');
      const chunk = item.value;
      if (terminal) throw new TextGenerationError('invalid_response');
      if (chunk.type === 'delta') {
        if (typeof chunk.text !== 'string')
          throw new TextGenerationError('invalid_response');
        units += chunk.text.length;
        if (units > CHAT_LIMITS.answer)
          throw new TextGenerationError('invalid_response');
        bytes += encoder.encode(chunk.text).byteLength;
        if (bytes > CHAT_LIMITS.answer * 3)
          throw new TextGenerationError('invalid_response');
        if (chunk.text) chunks.push(chunk.text);
      } else if (chunk.type === 'complete' || chunk.type === 'blocked') {
        terminal = chunk.type;
        if (terminal === 'blocked') chunks.length = 0;
      } else throw new TextGenerationError('invalid_response');
    }
    if (terminal === 'blocked') return { blocked: true } as const;
    const text = chunks.join('');
    if (terminal !== 'complete' || !text.trim())
      throw new TextGenerationError('invalid_response');
    return { text, chunks };
  } catch (error) {
    chunks.length = 0;
    throw error;
  } finally {
    // Original outcome takes precedence; a broken iterator cannot hold this turn open.
    void Promise.resolve()
      .then(() => iterator.return?.())
      .catch(() => {});
  }
}
