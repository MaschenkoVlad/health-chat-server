import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { SseWriter } from './sse-writer';
import { TurnCancelledError } from '../../application/ports/text-generation.error';
import { negotiateResponse } from './negotiate-response';

it.each([
  ['text/event-stream;q=0, */*;q=1', 'json'],
  ['application/json;q=0, text/event-stream;q=0.5', 'sse'],
  ['text/event-stream;q=1, application/json;q=1', 'json'],
  ['TEXT/EVENT-STREAM;q=0.8, application/json;q=0.2', 'sse'],
  ['text/event-stream;q=0, text/event-stream;q=1, application/json', 'json'],
] as const)('negotiates %s', (accept, expected) =>
  expect(negotiateResponse(accept)).toBe(expected),
);

function transport() {
  const response = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    status: jest.fn(),
    set: jest.fn(),
    flushHeaders: jest.fn(),
    write: jest.fn(() => true),
    end: jest.fn(),
    destroy: jest.fn(),
  });
  const controller = new AbortController();
  // Only the Express methods used by the writer are supplied by this test double.
  const writer = new SseWriter(
    response as unknown as Response,
    controller.signal,
  );
  return { response, controller, writer };
}
const delivery = {
  modelId: 'groq-default',
  reply: { answer: 'onetwo', outcome: 'answer' as const },
  chunks: ['one', 'two'],
};

it('waits for drain before writing more and removes temporary listeners', async () => {
  const { response, writer } = transport();
  response.write.mockReturnValueOnce(false);
  const pending = writer.deliver(delivery, 'synthetic');
  expect(response.write).toHaveBeenCalledTimes(1);
  response.emit('drain');
  await pending;
  expect(response.write).toHaveBeenCalledTimes(4);
  expect(response.end).toHaveBeenCalledTimes(1);
  expect(response.eventNames()).toEqual([]);
  writer.fail('STREAM_FAILURE', 'The response stream failed.');
  expect(response.write).toHaveBeenCalledTimes(4);
  expect(response.end).toHaveBeenCalledTimes(1);
});

it('stops post-review writes on disconnect, without error/complete after close', async () => {
  const { response, writer, controller } = transport();
  response.write.mockReturnValueOnce(false);
  const pending = expect(
    writer.deliver(delivery, 'synthetic'),
  ).rejects.toBeInstanceOf(TurnCancelledError);
  response.destroyed = true;
  controller.abort();
  response.emit('close');
  await pending;
  writer.fail('STREAM_FAILURE', 'The response stream failed.');
  expect(response.write).toHaveBeenCalledTimes(1);
  expect(response.end).not.toHaveBeenCalled();
  expect(response.eventNames()).toEqual([]);
});

it('bounds stalled drain and emits at most one error without complete', async () => {
  jest.useFakeTimers();
  try {
    const { response, writer } = transport();
    response.write.mockReturnValueOnce(false);
    const pending = expect(
      writer.deliver(delivery, 'synthetic'),
    ).rejects.toThrow('Stream drain timed out.');
    await jest.advanceTimersByTimeAsync(5000);
    await pending;
    writer.fail('STREAM_FAILURE', 'The response stream failed.');
    response.writableEnded = true;
    writer.fail('STREAM_FAILURE', 'The response stream failed.');
    expect(response.end).toHaveBeenCalledTimes(1);
    expect(response.end).toHaveBeenCalledWith(
      'event: error\ndata: {"code":"STREAM_FAILURE","message":"The response stream failed."}\n\n',
    );
    expect(response.eventNames()).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});
