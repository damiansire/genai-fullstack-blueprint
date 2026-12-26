// Stability: 1 - Experimental (node:test + module mocks)
//
// The embedding model takes seconds and hundreds of MB to load. Requests that
// arrived together on a cold start each saw "not loaded yet" and each started a
// load of its own. The transformers library is mocked: what is under test is how
// many times the service asks for the model, not the model.
import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

type Extractor = (text: string) => Promise<{ data: Float32Array }>;

/** One entry per model load the service started, settled by the test. */
const loads: Array<PromiseWithResolvers<Extractor>> = [];
const pipeline = mock.fn(() => {
  const load = Promise.withResolvers<Extractor>();
  loads.push(load);
  return load.promise;
});

mock.module('@huggingface/transformers', { namedExports: { pipeline } });

// Import AFTER the mock is registered so the service binds to the double.
const { EmbeddingService } = await import('./embeddingService.ts');

const extractor: Extractor = async (text) => ({ data: new Float32Array([text.length]) });

/** Lets every pending promise callback run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('EmbeddingService model loading', () => {
  let service: InstanceType<typeof EmbeddingService>;

  beforeEach(() => {
    loads.length = 0;
    // A cold service per test: the shared instance keeps its model once loaded.
    service = Reflect.construct(EmbeddingService, []);
  });

  it('loads the model once for requests that arrive together on a cold start', async () => {
    const requests = ['a', 'bb', 'ccc'].map((text) => service.generateEmbedding(text));
    await settle();
    // One more while the model is still loading, not just in the same tick.
    requests.push(service.generateEmbedding('dddd'));
    await settle();

    assert.equal(loads.length, 1);
    loads[0]!.resolve(extractor);

    const lengths = (await Promise.all(requests)).map((embedding) => embedding[0]);
    assert.deepEqual(lengths, [1, 2, 3, 4], 'each request gets its own embedding');

    await service.generateEmbedding('later');
    assert.equal(loads.length, 1, 'a loaded model is reused');
  });

  it('fails every waiting request when the load fails, and retries on the next one', async () => {
    const waiting = Promise.allSettled([
      service.generateEmbedding('a'),
      service.generateEmbedding('b'),
    ]);
    await settle();
    assert.equal(loads.length, 1);
    loads[0]!.reject(new Error('download failed'));
    assert.deepEqual(
      (await waiting).map((result) => result.status),
      ['rejected', 'rejected'],
    );

    const retries = [service.generateEmbedding('a'), service.generateEmbedding('bb')];
    await settle();
    assert.equal(loads.length, 2, 'the failed load is not kept, and the retry is shared too');
    loads[1]!.resolve(extractor);
    assert.deepEqual(
      (await Promise.all(retries)).map((embedding) => embedding[0]),
      [1, 2],
    );
  });
});
