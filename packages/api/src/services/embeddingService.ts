import { pipeline } from '@huggingface/transformers';
import { logger } from '../core/logger.js';

// Disable fetching models from huggingface locally if preferred, but usually we let it cache.
// env.allowLocalModels = true;
// env.useBrowserCache = false;

export class EmbeddingService {
  private static instance: EmbeddingService;
  private extractor: any = null;
  /** The load in progress, shared by the requests that arrive before it ends. */
  private loading: Promise<void> | null = null;

  private constructor() {}

  public static getInstance(): EmbeddingService {
    if (!EmbeddingService.instance) {
      EmbeddingService.instance = new EmbeddingService();
    }
    return EmbeddingService.instance;
  }

  public async initialize(): Promise<void> {
    if (this.extractor) return;
    // Cleared once settled, so a failed load is not kept and the next request retries.
    this.loading ??= this.loadModel().finally(() => {
      this.loading = null;
    });
    await this.loading;
  }

  private async loadModel(): Promise<void> {
    try {
      logger.info('Initializing local embedding model (Xenova/gte-base)...');
      // Load the feature extraction pipeline using Xenova/gte-base
      this.extractor = await pipeline('feature-extraction', 'Xenova/gte-base', {
        dtype: 'q8', // Use the 8-bit quantized weights for faster inference and lower memory
      });
      logger.info('Local embedding model initialized successfully.');
    } catch (error) {
      logger.error(
        'Failed to initialize local embedding model',
        {},
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    }
  }

  public async generateEmbedding(text: string): Promise<Float32Array> {
    if (!this.extractor) {
      await this.initialize();
    }

    // Generate embeddings
    const output = await this.extractor(text, { pooling: 'mean', normalize: true });
    return output.data as Float32Array;
  }
}

export const embeddingService = EmbeddingService.getInstance();
