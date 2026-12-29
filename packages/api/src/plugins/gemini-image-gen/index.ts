import { IModelStrategy, ProcessContext, ModelOutput } from '../../domain/ai/strategy.interface.js';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { logger } from '../../core/logger.js';
import { generateContent } from '../../infrastructure/ai/gemini-client.js';
import { ApiError } from '../../core/ApiError.js';

/**
 * Boundary validation for `inputImages` (request side). The AJV `configSchema`
 * below only requires `data`/`mimeType` to be present strings — it does not
 * bound the base64 size, whitelist a MIME type, or cap how many images are
 * sent (see AGENTS.md: "Validate all boundary input with zod"). This is the
 * real, request-side counterpart to `geminiResponseSchema` (which only
 * validates what Gemini sends BACK).
 *
 * Limits mirror the file-upload path already enforced for multipart uploads
 * on this same route (`modelRoutes.ts`: 10MB / 5 files / image mimetypes),
 * so base64 JSON input can't bypass a limit that binary upload already has.
 */
const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;

/** 10MB decoded, expressed as a base64-string length bound (base64 is ~4/3 the raw byte size). */
const MAX_BASE64_IMAGE_LENGTH = Math.ceil((10 * 1024 * 1024 * 4) / 3);

const MAX_INPUT_IMAGES = 5;

/** RFC 4648 base64 alphabet, optional padding — rejects garbage/URLs/data-URI prefixes disguised as "base64". */
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const inputImageRequestSchema = z.object({
  data: z
    .string()
    .min(1, 'inputImages[].data must not be empty')
    .max(
      MAX_BASE64_IMAGE_LENGTH,
      `inputImages[].data exceeds the 10MB decoded image limit (${MAX_BASE64_IMAGE_LENGTH} base64 chars)`,
    )
    .refine((v) => BASE64_PATTERN.test(v), 'inputImages[].data must be valid base64'),
  mimeType: z.enum(ALLOWED_IMAGE_MIME_TYPES, {
    message: `inputImages[].mimeType must be one of: ${ALLOWED_IMAGE_MIME_TYPES.join(', ')}`,
  }),
});

const inputImagesRequestSchema = z
  .array(inputImageRequestSchema)
  .max(MAX_INPUT_IMAGES, `inputImages cannot contain more than ${MAX_INPUT_IMAGES} images`)
  .optional();

/**
 * Boundary schema for the Gemini `generateContent` response. Only the structure
 * we read in `process` and `extractOutputFromResponse` is pinned (candidates → content.parts
 * with optional `text` / `inlineData` / `thought`); everything else is
 * passthrough so the provider can add fields without breaking us.
 */
const geminiPartSchema = z
  .object({
    text: z.string().optional(),
    thought: z.boolean().optional(),
    inlineData: z
      .object({ data: z.string(), mimeType: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

const geminiResponseSchema = z
  .object({
    candidates: z
      .array(
        z
          .object({
            content: z
              .object({ parts: z.array(geminiPartSchema).optional() })
              .passthrough()
              .optional(),
            finishReason: z.string().optional(),
          })
          .passthrough(),
      )
      .optional(),
    promptFeedback: z.object({ blockReason: z.string().optional() }).passthrough().optional(),
  })
  .passthrough();

type GeminiResponse = z.infer<typeof geminiResponseSchema>;

/**
 * Input parameters for Gemini Image Generation
 */
export interface GeminiImageGenInput {
  prompt: string;
  aspectRatio?: '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '4:5' | '5:4' | '9:16' | '16:9' | '21:9';
  responseModalities?: ('Image' | 'Text')[];
  inputImages?: Array<{
    data: string; // base64
    mimeType: string;
  }>;
}

/**
 * Output from Gemini Image Generation
 */
export interface GeminiImageGenOutput {
  images: Array<{
    data: string; // base64
    mimeType: string;
  }>;
  text?: string;
}

/**
 * Model ID for registration
 */
export const modelId = 'gemini-image-gen';

/**
 * JSON Schema for input validation
 */
export const configSchema = {
  type: 'object',
  properties: {
    prompt: {
      type: 'string',
      description: 'Descriptive text prompt for image generation or editing',
      minLength: 1,
      maxLength: 8192,
    },
    aspectRatio: {
      type: 'string',
      description: 'Aspect ratio for generated image',
      enum: ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'],
      default: '1:1',
    },
    responseModalities: {
      type: 'array',
      description: 'Output modalities (Image, Text, or both)',
      items: {
        type: 'string',
        enum: ['Image', 'Text'],
      },
      default: ['Image', 'Text'],
    },
    inputImages: {
      type: 'array',
      description: 'Optional input images for editing or composition',
      items: {
        type: 'object',
        properties: {
          data: { type: 'string', description: 'Base64 encoded image data' },
          mimeType: { type: 'string', description: 'Image MIME type' },
        },
        required: ['data', 'mimeType'],
      },
    },
  },
  required: ['prompt'],
};

/**
 * Gemini 3.1 Flash Lite Image strategy (Nano Banana 2 Lite), the replacement
 * that Google names for gemini-2.5-flash-image, which shuts down on 2027-03-15:
 * https://ai.google.dev/gemini-api/docs/deprecations
 * Supports text-to-image and image editing capabilities
 */
export class ModelStrategy implements IModelStrategy<
  GeminiImageGenInput,
  ModelOutput<GeminiImageGenOutput>
> {
  readonly answersWith = 'image';
  readonly modelName = 'gemini-3.1-flash-lite-image';
  readonly description =
    'Gemini 3.1 Flash Lite Image - Text-to-Image, Image Editing, Style Transfer';

  /**
   * Process image generation request
   */
  async process(
    params: GeminiImageGenInput,
    _context: ProcessContext,
  ): Promise<ModelOutput<GeminiImageGenOutput>> {
    const startTime = performance.now();

    try {
      logger.info('Processing Gemini Image Generation request', {
        prompt: `${params.prompt.substring(0, 100)}...`,
        aspectRatio: params.aspectRatio || '1:1',
        inputImages: params.inputImages?.length || 0,
      });

      // Boundary validation for multimodal input (size/MIME/count) — the AJV
      // configSchema does not bound these; see inputImagesRequestSchema above.
      const parsedImages = inputImagesRequestSchema.safeParse(params.inputImages);
      if (!parsedImages.success) {
        throw ApiError.badRequest(
          `Invalid inputImages: ${parsedImages.error.issues.map((i) => i.message).join('; ')}`,
        );
      }

      // Build the content parts for the request
      const parts = this.buildContentParts(params);

      // Configure the request
      const config: any = {
        imageConfig: {
          aspectRatio: params.aspectRatio || '1:1',
        },
      };

      if (params.responseModalities && params.responseModalities.length > 0) {
        // Our schema says 'Image', Google's reference says 'IMAGE':
        // https://ai.google.dev/api/generate-content
        config.responseModalities = params.responseModalities.map((name) => name.toUpperCase());
      }

      logger.info('Calling Gemini API...');

      const response = await generateContent(
        this.modelName,
        { contents: [{ role: 'user', parts }], generationConfig: config },
        geminiResponseSchema,
      );
      const processingTime = Math.round(performance.now() - startTime);

      logger.info(`✅ Gemini API responded in ${processingTime}ms`);

      const blockReason = response.promptFeedback?.blockReason;
      if (blockReason) {
        throw ApiError.validation(`Gemini blocked this prompt (${blockReason}).`);
      }

      // Extract images and text from response
      const output = this.extractOutputFromResponse(response);

      // Google answers 200 without an image when it declines to draw. The reason
      // is in the finish reason or in the text, unless only text was asked for.
      const modalities = params.responseModalities ?? [];
      const wantsImage = modalities.length === 0 || modalities.includes('Image');
      if (wantsImage && output.images.length === 0) {
        const finishReason = response.candidates?.[0]?.finishReason ?? 'UNKNOWN';
        throw new ApiError(
          502,
          `Gemini returned no image (finish reason: ${finishReason}).` +
            (output.text ? ` It answered: ${output.text}` : ''),
        );
      }

      logger.info(`📊 Generated ${output.images.length} image(s)`);
      if (output.text) {
        logger.info(`📝 Text: ${output.text.substring(0, 100)}...`);
      }

      return {
        result: output,
        metadata: {
          processingTime,
          modelVersion: this.modelName,
          apiProvider: 'Google Gemini',
          aspectRatio: params.aspectRatio || '1:1',
          hasInputImages: (params.inputImages?.length || 0) > 0,
          mode: params.inputImages?.length ? 'image-editing' : 'text-to-image',
          imagesGenerated: output.images.length,
        },
      };
    } catch (error) {
      logger.error('Gemini Image Generation error', {}, error);

      // Preserve ApiError's statusCode (e.g. 400 for bad input) instead of
      // flattening every failure into a generic wrapped Error -> 500.
      if (error instanceof ApiError) {
        throw error;
      }

      if (error instanceof Error) {
        throw new Error(`Gemini Image Generation failed: ${error.message}`);
      }

      throw new Error('Gemini Image Generation failed: Unknown error');
    }
  }

  /**
   * Build content parts for Gemini API request
   */
  private buildContentParts(params: GeminiImageGenInput): any {
    const parts: any[] = [];

    // Add input images first if provided (for editing mode)
    if (params.inputImages && params.inputImages.length > 0) {
      for (const image of params.inputImages) {
        parts.push({
          inlineData: {
            mimeType: image.mimeType,
            data: image.data,
          },
        });
      }
    }

    // Add text prompt
    parts.push({
      text: params.prompt,
    });

    return parts;
  }

  /**
   * Extract images and text from Gemini response
   */
  private extractOutputFromResponse(response: GeminiResponse): GeminiImageGenOutput {
    const output: GeminiImageGenOutput = {
      images: [],
    };

    // Process all candidates (usually just one)
    if (response.candidates && response.candidates.length > 0) {
      const candidate = response.candidates[0];

      if (candidate?.content && candidate.content.parts) {
        for (const part of candidate.content.parts) {
          // Drafts of a model that thinks, not the picture that was asked for.
          if (part.thought) continue;

          // Extract text
          if (part.text) {
            if (!output.text) {
              output.text = part.text;
            } else {
              output.text += '\n' + part.text;
            }
          }

          // Extract images
          if (part.inlineData) {
            output.images.push({
              data: part.inlineData.data,
              mimeType: part.inlineData.mimeType || 'image/png',
            });
          }
        }
      }
    }

    return output;
  }
}
