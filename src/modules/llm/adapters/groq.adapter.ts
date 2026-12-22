import OpenAI, { APIUserAbortError } from 'openai';
import type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionCreateParamsStreaming,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions';
import type { GroqConfiguration } from '../../../config/environment';
import {
  TextGenerationError,
  TurnCancelledError,
} from '../../chat/application/ports/text-generation.error';
import type {
  TextGenerationChunk,
  TextGenerationPort,
  TextGenerationRequest,
  TextGenerationResult,
  CallOptions,
} from '../../chat/application/ports/text-generation.port';
import type {
  StructuredDecisionPort,
  StructuredDecisionRequest,
} from '../../chat/application/ports/structured-decision.port';
import { DECISION_SCHEMAS } from './decision-schemas';
import { withProviderDeadline, withProviderStream } from './provider-deadline';
import { CHAT_LIMITS } from '../../chat/application/context/dialogue';

/** Groq-only outbound adapter. SDK objects and failures stay inside this boundary.
 * @remarks Construction makes no network request. Automatic retries and SDK logs are disabled.
 * @see docs/learning/llm-integration.md
 */
export class GroqAdapter implements TextGenerationPort, StructuredDecisionPort {
  private readonly client: OpenAI;

  constructor(private readonly config: GroqConfiguration) {
    this.client = new OpenAI({
      apiKey: config.GROQ_API_KEY,
      baseURL: 'https://api.groq.com/openai/v1',
      timeout: config.GROQ_TIMEOUT_MS,
      maxRetries: 0,
      logLevel: 'off',
      organization: null,
      project: null,
    });
  }

  /** Performs one non-streaming Chat Completion and accepts only completed text.
   * @throws TextGenerationError with a safe category and no raw upstream payload.
   * @see docs/api/chat.md
   */
  async generate(
    request: TextGenerationRequest,
  ): Promise<TextGenerationResult> {
    return this.complete(
      [
        { role: 'system', content: request.systemPrompt },
        ...(request.history ?? []).map((turn) => ({
          role: turn.role,
          content: turn.content,
        })),
        { role: 'user', content: request.userMessage },
      ],
      this.config.GROQ_MAX_OUTPUT_TOKENS,
      request,
    );
  }

  /** Maps real Chat Completion deltas; stop metadata plus nonblank text is required.
   * SDK request signal and iterator return abort local transport (OpenAI 7.65.0).
   * Only content crosses the port; reasoning/refusal payloads never do.
   */
  async *stream(
    request: TextGenerationRequest,
  ): AsyncGenerator<TextGenerationChunk> {
    const parameters: ChatCompletionCreateParamsStreaming & {
      include_reasoning: false;
    } = {
      model: this.config.GROQ_MODEL,
      messages: [
        { role: 'system', content: request.systemPrompt },
        ...(request.history ?? []),
        { role: 'user', content: request.userMessage },
      ],
      stream: true,
      max_completion_tokens: this.config.GROQ_MAX_OUTPUT_TOKENS,
      reasoning_effort: 'low',
      include_reasoning: false,
    };
    let finished = false;
    let hasText = false;
    try {
      for await (const chunk of withProviderStream(
        this.config.GROQ_TIMEOUT_MS,
        request,
        (timeout, signal) =>
          this.client.chat.completions.create(parameters, {
            timeout,
            signal,
            maxRetries: 0,
          }),
      )) {
        if (!Array.isArray(chunk?.choices))
          throw new TextGenerationError('invalid_response');
        if (chunk.choices.length === 0) continue; // usage-only metadata
        if (chunk.choices.length !== 1 || finished)
          throw new TextGenerationError('invalid_response');
        const choice = chunk.choices[0];
        if (choice.index !== 0)
          throw new TextGenerationError('invalid_response');
        const delta = choice.delta;
        if (choice.finish_reason === 'content_filter' || delta?.refusal) {
          yield { type: 'blocked' };
          return;
        }
        if (
          !delta ||
          delta.tool_calls?.length ||
          delta.function_call ||
          (delta.role && delta.role !== 'assistant') ||
          (choice.finish_reason && choice.finish_reason !== 'stop')
        )
          throw new TextGenerationError('invalid_response');
        const text = delta.content;
        if (text != null && typeof text !== 'string')
          throw new TextGenerationError('invalid_response');
        if (text) {
          if (text.length > CHAT_LIMITS.answer)
            throw new TextGenerationError('invalid_response');
          hasText ||= !!text.trim();
          yield { type: 'delta', text };
        }
        finished = choice.finish_reason === 'stop';
      }
      if (!finished || !hasText)
        throw new TextGenerationError('invalid_response');
      yield { type: 'complete' };
    } catch (error: unknown) {
      this.fail(error);
    }
  }

  /** GPT-OSS 20B supports strict json_schema. No JSON-mode fallback or repair. */
  async decide(
    request: StructuredDecisionRequest,
  ): Promise<TextGenerationResult> {
    return this.complete(
      [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.data },
      ],
      request.maxOutputTokens,
      request,
      {
        type: 'json_schema',
        json_schema: {
          name: request.kind,
          strict: true,
          schema: DECISION_SCHEMAS[request.kind],
        },
      },
    );
  }

  private async complete(
    messages: ChatCompletionMessageParam[],
    maxOutputTokens: number,
    options: CallOptions,
    responseFormat?: ChatCompletionCreateParamsNonStreaming['response_format'],
  ): Promise<TextGenerationResult> {
    // Groq's documented extension is absent from OpenAI's generated SDK types.
    // A structural intersection keeps it typed and confined to this adapter.
    const parameters: ChatCompletionCreateParamsNonStreaming & {
      include_reasoning: false;
    } = {
      model: this.config.GROQ_MODEL,
      messages,
      stream: false,
      max_completion_tokens: maxOutputTokens,
      reasoning_effort: 'low',
      include_reasoning: false,
      ...(responseFormat ? { response_format: responseFormat } : {}),
    };

    try {
      const response = await withProviderDeadline(
        this.config.GROQ_TIMEOUT_MS,
        options,
        (timeout, signal) =>
          this.client.chat.completions.create(parameters, {
            timeout,
            signal,
            maxRetries: 0,
          }),
      );
      const choice = response?.choices?.[0];
      // A structured filter signal is distinct from malformed or truncated output.
      if (
        response?.choices?.length === 1 &&
        choice?.finish_reason === 'content_filter'
      ) {
        return { blocked: true };
      }
      const message = choice?.message;
      if (
        response?.choices?.length === 1 &&
        choice?.finish_reason === 'stop' &&
        message?.role === 'assistant' &&
        typeof message.refusal === 'string' &&
        message.refusal.trim()
      ) {
        return { blocked: true };
      }
      const text = message?.content;
      if (
        response?.choices?.length !== 1 ||
        choice?.finish_reason !== 'stop' ||
        message?.role !== 'assistant' ||
        message.tool_calls?.length ||
        message.function_call ||
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > (responseFormat ? 4096 : CHAT_LIMITS.answer)
      ) {
        throw new TextGenerationError('invalid_response');
      }
      return { text: text.trim() };
    } catch (error: unknown) {
      this.fail(error);
    }
  }
  private fail(error: unknown): never {
    if (
      error instanceof TextGenerationError ||
      error instanceof TurnCancelledError
    )
      throw error;
    if (
      error instanceof APIUserAbortError ||
      (error instanceof Error && error.name === 'AbortError')
    )
      throw new TurnCancelledError();
    if (error instanceof SyntaxError)
      throw new TextGenerationError('invalid_response');
    if (error instanceof OpenAI.APIConnectionTimeoutError) {
      throw new TextGenerationError('timeout');
    }
    if (error instanceof OpenAI.APIConnectionError) {
      throw new TextGenerationError('unavailable');
    }
    if (error instanceof OpenAI.APIError) {
      if (error.status === 429) throw new TextGenerationError('rate_limit');
      if (error.status === 408 || error.status === 504)
        throw new TextGenerationError('timeout');
      if (error.status === 500 || error.status === 502 || error.status === 503)
        throw new TextGenerationError('unavailable');
    }
    throw new TextGenerationError('upstream_failure');
  }
}
