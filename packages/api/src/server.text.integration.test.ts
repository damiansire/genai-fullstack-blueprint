// Integration test for the Text Generation page's request, over real HTTP and
// against the REAL gemini-text-gen plugin. Only Google is simulated.
//
// The plugin before this one put the id of the caller's gateway key in the URL
// as the Google key, and no test covered it: every request failed.
import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

const KEY = 'text-itest';
const GEMINI_KEY = 'itest-gemini-key';

process.env['DB_PATH'] = ':memory:';
process.env['PORT'] = '0';
process.env['NODE_ENV'] = 'test';
process.env['API_KEY_1'] = `${KEY}:read,write`;

// Imported after the env is set: `config` snapshots these values at load time.
const { Server } = await import('./server.ts');
const { shutdownWorkerPools } = await import('./infrastructure/workers/workerPool.ts');

describe('Text Generation over HTTP', () => {
  let server: InstanceType<typeof Server>;
  let base: string;
  const realFetch = globalThis.fetch;
  const google = mock.fn(async (_init?: RequestInit) => new Response('{}'));

  before(async () => {
    mock.method(globalThis, 'fetch', (input: string, init?: RequestInit) =>
      input.startsWith(base) ? realFetch(input, init) : google(init),
    );
    server = new Server();
    await server.start();
    base = `http://127.0.0.1:${server.getPort()}`;
  });

  after(async () => {
    await server.stop();
    await shutdownWorkerPools();
    mock.restoreAll();
  });

  beforeEach(() => {
    process.env['GEMINI_API_KEY'] = GEMINI_KEY;
    google.mock.resetCalls();
  });

  const post = (action: 'stream' | 'invoke', prompt: string) =>
    fetch(`${base}/api/models/gemini-text-gen/${action}`, {
      method: 'POST',
      headers: { connection: 'close', 'content-type': 'application/json', 'x-api-key': KEY },
      body: JSON.stringify({ prompt, maxTokens: 256, stream: action === 'stream' }),
    });

  it('streams the text that Gemini answered', async () => {
    google.mock.mockImplementationOnce(async () =>
      Response.json({
        candidates: [
          { content: { parts: [{ text: 'A gateway.' }], role: 'model' }, finishReason: 'STOP' },
        ],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 },
      }),
    );

    const body = await (await post('stream', 'What is this?')).text();

    const text = [...body.matchAll(/^data: (\{"text".*\})$/gm)]
      .map((match) => JSON.parse(match[1]!).text)
      .join('');
    assert.equal(text, 'A gateway.');
    assert.match(body, /data: \[DONE\]/);
    const sent = new Headers(google.mock.calls[0]!.arguments[0]?.headers);
    assert.equal(sent.get('x-goog-api-key'), GEMINI_KEY);
  });

  it('keeps saying that the key is missing, however many times it is tried', async () => {
    delete process.env['GEMINI_API_KEY'];

    // One more than the three failures that open the circuit breaker, which
    // would replace the message with an error of the fallback model.
    for (let attempt = 1; attempt <= 4; attempt++) {
      const body = await (await post('stream', `attempt ${attempt}`)).text();
      assert.match(body, /event: error\ndata: .*GEMINI_API_KEY is missing/, `attempt ${attempt}`);
    }

    const res = await post('invoke', 'without streaming');
    assert.equal(res.status, 503);
    assert.match(await res.text(), /GEMINI_API_KEY is missing/);
    assert.equal(google.mock.callCount(), 0);
  });

  it('does not pass on what a provider error says', async () => {
    google.mock.mockImplementationOnce(async () =>
      Response.json({ error: { code: 400, message: 'internal detail' } }, { status: 400 }),
    );

    const body = await (await post('stream', 'provider error')).text();

    assert.match(body, /event: error\ndata: \{"message":"Stream failed"\}/);
  });
});
