// Boots the real app and asks the same thing twice: the second answer comes from
// the cache, so the quota that GET /api/user/quota reports must not move.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Server } from '../../server.ts';
import { modelFactory } from '../../infrastructure/ai/factory.ts';
import { schemaRegistry } from '../../infrastructure/ai/registry.ts';
import { shutdownWorkerPools } from '../../infrastructure/workers/workerPool.ts';

const VALID_KEY = 'quota-itest-key';
const MODEL_ID = 'itest-metered';
const TOKENS_PER_CALL = 120;
// Long enough for /stream to cut it: it stops at about 1,000 tokens of 4 characters.
const LONG_ANSWER = 'word '.repeat(1_600);

const headers = {
  connection: 'close',
  'content-type': 'application/json',
  'x-api-key': VALID_KEY,
};

describe('token quota and the response cache', () => {
  let server: Server;
  let base: string;
  let providerCalls = 0;

  const ask = async (path: string, prompt: string) => {
    const res = await fetch(`${base}/api/models/${MODEL_ID}/${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ prompt }),
    });
    assert.equal(res.status, 200);
    return res.text();
  };

  const usedTokens = async () => {
    const res = await fetch(`${base}/api/user/quota`, { headers });
    return ((await res.json()) as { usedTokens: number }).usedTokens;
  };

  before(async () => {
    process.env['DB_PATH'] = ':memory:';
    process.env['PORT'] = '0';
    process.env['NODE_ENV'] = 'test';
    process.env['API_KEY_1'] = `${VALID_KEY}:read,write`;

    modelFactory.register(MODEL_ID, () => ({
      process: async ({ prompt }: { prompt: string }) => {
        providerCalls++;
        return {
          result: { text: prompt.startsWith('long') ? LONG_ANSWER : 'an answer' },
          metadata: { usageMetadata: { totalTokenCount: TOKENS_PER_CALL } },
        };
      },
    }));
    schemaRegistry.register(MODEL_ID, {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    });

    server = new Server();
    await server.start();
    base = `http://127.0.0.1:${server.getPort()}`;
  });

  after(async () => {
    await server.stop();
    await shutdownWorkerPools();
  });

  for (const path of ['invoke', 'stream']) {
    it(`${path}: a cached answer does not spend quota`, async () => {
      const callsBefore = providerCalls;
      const usedBefore = await usedTokens();

      await ask(path, `question for ${path}`);
      assert.equal(await usedTokens(), usedBefore + TOKENS_PER_CALL);

      await ask(path, `question for ${path}`);
      assert.equal(providerCalls, callsBefore + 1, 'the second answer must come from the cache');
      assert.equal(await usedTokens(), usedBefore + TOKENS_PER_CALL);
    });
  }

  it('an answer that the stream cuts is charged, and asking again is free', async () => {
    const usedBefore = await usedTokens();

    assert.match(await ask('stream', 'long question'), /Stream aborted/);
    assert.equal(await usedTokens(), usedBefore + TOKENS_PER_CALL);

    assert.ok((await ask('invoke', 'long question')).includes(LONG_ANSWER));
    assert.equal(await usedTokens(), usedBefore + TOKENS_PER_CALL);
  });
});
