import {
  ApiError,
  BlockedReason,
  FinishReason,
  type GenerateContentResponse,
  GoogleGenAI,
  ThinkingLevel,
  type Content,
} from '@google/genai';
import type { GeminiConfiguration } from '../../../config/environment';
import { TextGenerationError } from '../../chat/application/ports/text-generation.error';
import type {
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
import { withProviderDeadline } from './provider-deadline';
import { CHAT_LIMITS } from '../../chat/application/context/dialogue';

const promptPolicyBlocks = new Set([
  BlockedReason.SAFETY,
  BlockedReason.BLOCKLIST,
  BlockedReason.PROHIBITED_CONTENT,
]);
const responsePolicyBlocks = new Set([
  FinishReason.SAFETY,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
  FinishReason.RECITATION,
]);

/** Gemini Developer API adapter; SDK types and policy signals stay at this boundary.
 * @remarks Uses an explicit API key/endpoint, one attempt, and no tools. Construction
 * makes no requests. Local abort does not guarantee service-side cancellation.
 * @see docs/learning/multi-provider-llm.md
 */
export class GeminiAdapter
  implements TextGenerationPort, StructuredDecisionPort
{
  private readonly client: GoogleGenAI;

  constructor(private readonly config: GeminiConfiguration) {
    this.client = new GoogleGenAI({
      apiKey: config.GEMINI_API_KEY,
      vertexai: false,
      httpOptions: {
        baseUrl: 'https://generativelanguage.googleapis.com',
        apiVersion: 'v1beta',
        timeout: config.GEMINI_TIMEOUT_MS,
        retryOptions: { attempts: 1 },
      },
    });
  }

  /** Maps history/current input and separate policy to generateContent with a deadline.
   * @throws TextGenerationError without provider payloads, headers or causes.
   */
  async generate(
    request: TextGenerationRequest,
  ): Promise<TextGenerationResult> {
    return this.complete(
      request.systemPrompt,
      [
        ...(request.history ?? []).map((turn) => ({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: turn.content }],
        })),
        { role: 'user', parts: [{ text: request.userMessage }] },
      ],
      this.config.GEMINI_MAX_OUTPUT_TOKENS,
      request,
    );
  }

  /** Uses schema-constrained generateContent JSON, never a prose-extraction fallback. */
  async decide(
    request: StructuredDecisionRequest,
  ): Promise<TextGenerationResult> {
    return this.complete(
      request.systemPrompt,
      [{ role: 'user', parts: [{ text: request.data }] }],
      request.maxOutputTokens,
      request,
      DECISION_SCHEMAS[request.kind],
    );
  }

  private async complete(
    systemPrompt: string,
    contents: Content[],
    maxOutputTokens: number,
    options: CallOptions,
    schema?: Record<string, unknown>,
  ): Promise<TextGenerationResult> {
    try {
      const response = await withProviderDeadline(
        this.config.GEMINI_TIMEOUT_MS,
        options,
        (timeout, signal) =>
          this.client.models.generateContent({
            model: this.config.GEMINI_MODEL,
            contents,
            config: {
              systemInstruction: systemPrompt,
              maxOutputTokens,
              httpOptions: { timeout, retryOptions: { attempts: 1 } },
              ...(schema
                ? {
                    responseMimeType: 'application/json',
                    responseJsonSchema: schema,
                  }
                : {}),
              thinkingConfig: {
                thinkingLevel: ThinkingLevel.MINIMAL,
                includeThoughts: false,
              },
              abortSignal: signal,
            },
          }),
      );
      return this.normalizeResponse(
        response,
        schema ? 4096 : CHAT_LIMITS.answer,
      );
    } catch (error: unknown) {
      if (error instanceof TextGenerationError) throw error;
      if (
        (error instanceof Error || error instanceof DOMException) &&
        ['AbortError', 'TimeoutError'].includes(error.name)
      ) {
        throw new TextGenerationError('timeout');
      }
      if (error instanceof ApiError) {
        if (error.status === 429) throw new TextGenerationError('rate_limit');
        if (error.status === 408 || error.status === 504)
          throw new TextGenerationError('timeout');
        if ([500, 502, 503].includes(error.status))
          throw new TextGenerationError('unavailable');
      }
      if (error instanceof SyntaxError)
        throw new TextGenerationError('invalid_response');
      // The SDK's fetch transport propagates native network TypeErrors.
      if (error instanceof TypeError)
        throw new TextGenerationError('unavailable');
      throw new TextGenerationError('upstream_failure');
    }
  }

  private normalizeResponse(
    response: GenerateContentResponse,
    maxLength: number,
  ): TextGenerationResult {
    const blockReason = response?.promptFeedback?.blockReason;
    if (blockReason && promptPolicyBlocks.has(blockReason))
      return { blocked: true };
    if (
      blockReason &&
      blockReason !== BlockedReason.BLOCKED_REASON_UNSPECIFIED
    ) {
      throw new TextGenerationError('invalid_response');
    }
    if (
      !Array.isArray(response?.candidates) ||
      response.candidates.length !== 1
    ) {
      throw new TextGenerationError('invalid_response');
    }
    const candidate = response.candidates[0];
    if (
      candidate?.finishReason &&
      responsePolicyBlocks.has(candidate.finishReason)
    ) {
      return { blocked: true };
    }
    const parts = candidate?.content?.parts;
    if (
      candidate?.finishReason !== FinishReason.STOP ||
      candidate.content?.role !== 'model' ||
      !Array.isArray(parts) ||
      parts.some(
        (part) =>
          !part ||
          typeof part.text !== 'string' ||
          Object.keys(part).some(
            (key) => !['text', 'thought', 'thoughtSignature'].includes(key),
          ),
      )
    ) {
      throw new TextGenerationError('invalid_response');
    }
    // Avoid response.text: its convenience getter can warn on mixed/non-text parts.
    // Never forward thought text, signatures, safety details or partial output.
    const rawText = parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .join('');
    const text = rawText.trim();
    if (!text || rawText.length > maxLength)
      throw new TextGenerationError('invalid_response');
    return { text };
  }
}
