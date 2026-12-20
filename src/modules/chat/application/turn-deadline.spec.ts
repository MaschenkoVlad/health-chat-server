import { TurnDeadline } from './turn-deadline';
import { TextGenerationError } from './ports/text-generation.error';

describe('TurnDeadline', () => {
  it('floors fractional remaining time for SDK compatibility and refuses less than 1 ms', async () => {
    let now = 0;
    const deadline = new TurnDeadline(100, () => now);
    now = 0.25;
    let received: number | undefined;
    await deadline.run(1000, (options) => {
      received = options.timeoutMs;
      return Promise.resolve('ok');
    });
    expect(received).toBe(99);
    now = 99.5;
    const operation = jest.fn(() => Promise.resolve('too late'));
    await expect(deadline.run(1000, operation)).rejects.toEqual(
      new TextGenerationError('timeout'),
    );
    expect(operation).not.toHaveBeenCalled();
  });
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
  });
  it('does not start a call after the deadline', async () => {
    let now = 0;
    const deadline = new TurnDeadline(100, () => now);
    const operation = jest.fn(() => Promise.resolve('ok'));
    now = 100;
    await expect(deadline.run(1000, operation)).rejects.toEqual(
      new TextGenerationError('timeout'),
    );
    expect(operation).not.toHaveBeenCalled();
  });
  it('bounds a never-settling port, aborts and releases its timer', async () => {
    let signal: AbortSignal | undefined;
    const result = new TurnDeadline(1000).run(500, (options) => {
      signal = options.signal;
      return new Promise(() => {});
    });
    const check = expect(result).rejects.toEqual(
      new TextGenerationError('timeout'),
    );
    await jest.advanceTimersByTimeAsync(500);
    await check;
    expect(signal?.aborted).toBe(true);
  });
  it('cleans up synchronous throws as well as rejected promises', async () => {
    await expect(
      new TurnDeadline(1000).run(500, () => {
        throw new TextGenerationError('unavailable');
      }),
    ).rejects.toEqual(new TextGenerationError('unavailable'));
    await expect(
      new TurnDeadline(1000).run(500, () =>
        Promise.reject(new TextGenerationError('rate_limit')),
      ),
    ).rejects.toEqual(new TextGenerationError('rate_limit'));
  });
  it('does not accept a result arriving at the expired boundary', async () => {
    let now = 0;
    const deadline = new TurnDeadline(100, () => now);
    await expect(
      deadline.run(100, () => {
        now = 100;
        return Promise.resolve('late');
      }),
    ).rejects.toEqual(new TextGenerationError('timeout'));
  });
});
