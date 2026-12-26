// Integration test for the Tool Registry as the Tool Explorer uses it, over real HTTP.
//
// Two faults hid behind an empty page. The registry was seeded in the Server
// constructor, before the database was open, so nothing was ever stored; and the
// empty query the page opens with was rejected with a 400. The chain suite did
// search the registry, but only looked at the status code.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const KEY = 'tools-itest';

process.env['DB_PATH'] = ':memory:';
process.env['PORT'] = '0';
process.env['NODE_ENV'] = 'test';
process.env['API_KEY_1'] = `${KEY}:read,write`;

// Imported after the env is set: `config` snapshots these values at load time.
const { Server } = await import('./server.ts');
const { handleMcpRequest } = await import('./infrastructure/mcp/mcp-handlers.ts');

const HEADERS = {
  connection: 'close',
  'content-type': 'application/json',
  'x-api-key': KEY,
} as const;
const SEEDED = ['analyze_security_logs', 'generate_code', 'search_tools', 'stream_telemetry'];

interface SearchBody {
  count: number;
  tools: Array<{ name: string; category: string; schema: { type: string } }>;
}

describe('Tool Registry over HTTP', () => {
  let server: InstanceType<typeof Server>;
  let base: string;

  before(async () => {
    server = new Server();
    await server.start();
    base = `http://127.0.0.1:${server.getPort()}`;
  });

  after(async () => {
    await server.stop();
  });

  const search = (body: unknown) =>
    fetch(`${base}/api/tools/search`, {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify(body),
    });

  it('lists every seeded tool for the empty query the Tool Explorer opens with', async () => {
    const res = await search({ query: '', limit: 20 });

    assert.equal(res.status, 200);
    const body = (await res.json()) as SearchBody;
    assert.deepEqual(
      body.tools.map((tool) => tool.name),
      SEEDED,
    );
    assert.equal(body.count, SEEDED.length);
  });

  it('still filters by keyword', async () => {
    const body = (await (await search({ query: ' iot ' })).json()) as SearchBody;
    assert.deepEqual(
      body.tools.map((tool) => tool.name),
      ['stream_telemetry'],
    );
  });

  it('serves the schema the dynamic form is built from', async () => {
    const res = await fetch(`${base}/api/tools/generate_code`, { headers: HEADERS });
    assert.equal(res.status, 200);
    const tool = (await res.json()) as SearchBody['tools'][number];
    assert.equal(tool.schema.type, 'object');
  });

  it('answers 400 when the query is missing or is not text', async () => {
    for (const body of [{}, { query: null }, { query: 5 }]) {
      assert.equal((await search(body)).status, 400, JSON.stringify(body));
    }
  });

  it('names each tool once in MCP tools/list', async () => {
    const response = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const { tools } = response?.result as { tools: Array<{ name: string }> };
    assert.deepEqual(tools.map((tool) => tool.name).sort(), SEEDED);
  });
});
