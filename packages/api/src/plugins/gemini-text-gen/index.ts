import { IModelStrategy, ProcessContext, ModelOutput } from '../../domain/ai/strategy.interface.js';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';

import { ApiError } from '../../core/ApiError.js';
import { logger } from '../../core/logger.js';
import {
  resilientTransport,
  TransportHttpError,
} from '../../infrastructure/http/resilient-transport.js';

/**
 * Boundary schema for the Gemini `generateContent` response. Only what we read
 * is pinned; the rest is passthrough so provider additions don't break us.
 * https://ai.google.dev/api/generate-content#v1beta.GenerateContentResponse
 */
const geminiTextResponseSchema = z
  .object({
    candidates: z
      .array(
        z
          .object({
            content: z
              .object({
                parts: z
                  .array(
                    z
                      .object({ text: z.string().optional(), thought: z.boolean().optional() })
                      .passthrough(),
                  )
                  .optional(),
              })
              .passthrough()
              .optional(),
            finishReason: z.string().optional(),
          })
          .passthrough(),
      )
      .optional(),
    promptFeedback: z.object({ blockReason: z.string().optional() }).passthrough().optional(),
    usageMetadata: z
      .object({
        promptTokenCount: z.number().optional(),
        candidatesTokenCount: z.number().optional(),
        thoughtsTokenCount: z.number().optional(),
        totalTokenCount: z.number().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

type GeminiTextResponse = z.infer<typeof geminiTextResponseSchema>;

/** Names the task, like `gemini-image-gen`, so it survives a change of Gemini model. */
export const modelId = 'gemini-text-gen';

const DEFAULT_MAX_TOKENS = 256;

/**
 * There is no temperature, topP or topK on purpose: Google deprecated them for
 * this model and every later one, and asks to remove them from all requests.
 * https://ai.google.dev/gemini-api/docs/whats-new-gemini-3.6#api-changes-and-parameter-updates
 */
export const configSchema = {
  type: 'object',
  properties: {
    prompt: {
      type: 'string',
      description: 'The text prompt to send to the model',
      minLength: 1,
      maxLength: 8192,
    },
    maxTokens: {
      type: 'integer',
      description: 'Maximum number of tokens to generate',
      minimum: 1,
      maximum: 1024,
      default: DEFAULT_MAX_TOKENS,
    },
    stopSequences: {
      type: 'array',
      description: 'Sequences where the model should stop generating',
      items: {
        type: 'string',
      },
      maxItems: 5,
    },
  },
  required: ['prompt'],
  additionalProperties: true,
};

interface GeminiTextGenInput {
  prompt: string;
  maxTokens?: number;
  stopSequences?: string[];
}

interface GeminiTextGenOutput {
  text: string;
  /** Gemini's own value, e.g. STOP, MAX_TOKENS or SAFETY. */
  finishReason: string;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

/**
 * The provider key, from the same variable as `gemini-image-gen`. The sample
 * value of env.example counts as missing: the start scripts load that file, so
 * without a .env it would be sent to Google as if it were a key.
 */
function readApiKey(): string {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey || /^your[-_]/i.test(apiKey)) {
    throw ApiError.serviceUnavailable(
      'GEMINI_API_KEY is missing. Set it in the .env file of the server and restart the API.',
    );
  }
  return apiKey;
}

/**
 * Provider errors are logged and some routes return them, and Google can quote
 * the key in one (a suspended key comes back as `api_key:<the key>`).
 */
function withoutKey(error: unknown, apiKey: string): unknown {
  const redact = (text: string) => text.replaceAll(apiKey, '[redacted]');

  if (error instanceof TransportHttpError) {
    return new TransportHttpError(
      error.status,
      redact(error.bodyText),
      error.isRetryable,
      error.retryAfterMs,
    );
  }
  if (error instanceof Error && error.message.includes(apiKey)) {
    return new Error(redact(error.message));
  }
  return error;
}

/** Gemini text generation through `generateContent`. */
export class ModelStrategy implements IModelStrategy<
  GeminiTextGenInput,
  ModelOutput<GeminiTextGenOutput>
> {
  // Stable, no shutdown date announced: https://ai.google.dev/gemini-api/docs/deprecations
  private readonly modelName = 'gemini-3.5-flash-lite';
  private readonly baseUrl = 'https://generativelanguage.googleapis.com/v1beta/models';

  async process(
    params: GeminiTextGenInput,
    _context: ProcessContext,
  ): Promise<ModelOutput<GeminiTextGenOutput>> {
    const startTime = performance.now();

    if (!params.prompt || typeof params.prompt !== 'string') {
      throw ApiError.badRequest('Prompt is required and must be a string');
    }
    const apiKey = readApiKey();

    logger.info('Processing Gemini text request', {
      promptLength: params.prompt.length,
      maxTokens: params.maxTokens ?? DEFAULT_MAX_TOKENS,
    });

    const response = await this.generate(params, apiKey);
    const output = this.extractOutput(response);
    const processingTime = Math.round(performance.now() - startTime);

    logger.info('Gemini text request completed', {
      responseLength: output.text.length,
      processingTime: `${processingTime}ms`,
      finishReason: output.finishReason,
      totalTokens: output.usage.totalTokens,
    });

    return {
      result: output,
      metadata: {
        processingTime,
        modelVersion: this.modelName,
        apiProvider: 'Google Gemini',
        timestamp: new Date().toISOString(),
        usageMetadata: {
          promptTokenCount: output.usage.promptTokens,
          candidatesTokenCount: output.usage.completionTokens,
          totalTokenCount: output.usage.totalTokens,
        },
      },
    };
  }

  private async generate(params: GeminiTextGenInput, apiKey: string): Promise<GeminiTextResponse> {
    try {
      return await resilientTransport.fetchJson(
        `${this.baseUrl}/${this.modelName}:generateContent`,
        {
          method: 'POST',
          // In a header and not in the URL, which proxies and logs keep.
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: params.prompt }] }],
            generationConfig: {
              maxOutputTokens: params.maxTokens ?? DEFAULT_MAX_TOKENS,
              ...(params.stopSequences?.length ? { stopSequences: params.stopSequences } : {}),
            },
          }),
        },
        geminiTextResponseSchema,
      );
    } catch (error) {
      throw withoutKey(error, apiKey);
    }
  }

  private extractOutput(response: GeminiTextResponse): GeminiTextGenOutput {
    const blockReason = response.promptFeedback?.blockReason;
    if (blockReason) {
      throw ApiError.validation(`Gemini blocked this prompt (${blockReason}).`);
    }

    const candidate = response.candidates?.[0];
    const finishReason = candidate?.finishReason ?? 'UNKNOWN';
    const text = (candidate?.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');

    if (!text) {
      throw new ApiError(502, `Gemini returned no text (finish reason: ${finishReason}).`);
    }

    // Protobuf JSON leaves out a count that is zero, so a missing one is a real 0.
    const usage = response.usageMetadata ?? {};
    return {
      text,
      finishReason,
      usage: {
        promptTokens: usage.promptTokenCount ?? 0,
        // Google bills thinking tokens as output, and the total includes them.
        completionTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
        totalTokens: usage.totalTokenCount ?? 0,
      },
    };
  }
}
