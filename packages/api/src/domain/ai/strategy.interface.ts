import type { ProcessContext } from './types.js';

export type { ProcessContext, ModelMetadata, ModelOutput } from './types.js';

/**
 * Generic interface for model strategies that process input and return output
 * @template TInput - Type of input data
 * @template TOutput - Type of output data
 */
export interface IModelStrategy<TInput, TOutput> {
  /**
   * What the model answers with, when it is not text. When a provider is down,
   * only a model that answers with the same can take its place.
   */
  readonly answersWith?: 'image' | 'scanned-text';

  /**
   * Process input data using the model strategy
   * @param params - Input parameters for processing
   * @param context - Context information (API keys, user info, etc.)
   * @returns Promise resolving to the processed output
   */
  process(params: TInput, context: ProcessContext): Promise<TOutput>;
}
