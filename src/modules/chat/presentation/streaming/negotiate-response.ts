import { HttpException } from '@nestjs/common';

/** Small Accept rule: exact JSON/SSE and wildcards; most-specific q wins.
 * SSE requires an explicit positive text/event-stream range; ties favor JSON.
 * Invalid q/parameters make that range unacceptable. Duplicate ranges use lowest q.
 * @see docs/api/chat-streaming.md
 */
export function negotiateResponse(accept?: string): 'json' | 'sse' {
  if (!accept?.trim()) return 'json';
  const ranges = accept
    .toLowerCase()
    .split(',')
    .map((entry) => {
      const [media, ...parameters] = entry
        .trim()
        .split(';')
        .map((part) => part.trim());
      let q = 1;
      let seen = false;
      for (const parameter of parameters) {
        if (seen || !/^q=(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(parameter)) {
          q = 0;
          break;
        }
        q = Number(parameter.slice(2));
        seen = true;
      }
      return { media, q };
    });
  const quality = (media: string) => {
    for (const match of [media, `${media.split('/')[0]}/*`, '*/*']) {
      const matching = ranges.filter((range) => range.media === match);
      if (matching.length) return Math.min(...matching.map((range) => range.q));
    }
    return 0;
  };
  const json = quality('application/json');
  const sse = ranges.some((range) => range.media === 'text/event-stream')
    ? quality('text/event-stream')
    : 0;
  if (sse > json) return 'sse';
  if (json > 0) return 'json';
  throw new HttpException(
    {
      statusCode: 406,
      code: 'NOT_ACCEPTABLE',
      message:
        'Accept must allow application/json or explicitly allow text/event-stream.',
    },
    406,
  );
}
