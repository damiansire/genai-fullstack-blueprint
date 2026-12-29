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
const { registerTool } = await import('./infrastructure/database/db.ts');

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

  it('answers the same 400 when no parser read the body', async () => {
    // Express 5 leaves req.body undefined here, and reading it was a 500.
    const { 'content-type': _json, ...headers } = HEADERS;
    for (const init of [
      { headers },
      { headers: { ...headers, 'content-type': 'text/plain' }, body: 'security' },
    ]) {
      const res = await fetch(`${base}/api/tools/search`, { method: 'POST', ...init });
      assert.equal(res.status, 400);
      const { error } = (await res.json()) as { error: { message: string } };
      assert.equal(error.message, 'Body must include a "query" string');
    }
  });

  it('names each tool once in MCP tools/list', async () => {
    const response = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const { tools } = response?.result as { tools: Array<{ name: string }> };
    assert.deepEqual(tools.map((tool) => tool.name).sort(), SEEDED);
  });

  // The tests from here on fill the registry past the cap, so they go last.
  const fillTheRegistry = () => {
    for (let i = 0; i < 25; i++) registerTool(`bulk_${i}`, 'filler', { type: 'object' });
  };

  it('accepts only a positive whole number as limit, and caps it at 20', async () => {
    fillTheRegistry();
    const count = async (limit?: number) =>
      ((await (await search({ query: '', limit })).json()) as SearchBody).count;

    assert.equal(await count(3), 3);
    assert.equal(await count(100), 20);
    assert.equal(await count(), 5, 'the default applies when no limit is sent');

    // SQLite reads a negative LIMIT as "no limit".
    for (const limit of [-1, 0, 1.5, '3', 'all', null, true]) {
      assert.equal((await search({ query: '', limit })).status, 400, JSON.stringify(limit));
    }
  });

  it('applies the same limit to search_tools over MCP', async () => {
    fillTheRegistry();
    const callSearch = async (args: Record<string, unknown>) => {
      const response = await handleMcpRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'search_tools', arguments: args },
      });
      return response?.result as { isError?: boolean; content: Array<{ text: string }> };
    };
    const count = async (args: Record<string, unknown>) =>
      JSON.parse((await callSearch(args)).content[0]!.text).length;

    assert.equal(await count({ query: '', limit: 3 }), 3);
    assert.equal(await count({ query: '', limit: 100 }), 20);
    assert.equal(await count({ query: '' }), 5);
    assert.equal(await count({ query: null, limit: null }), 5);

    const wrong = await callSearch({ query: '', limit: -1 });
    assert.equal(wrong.isError, true);
    assert.match(wrong.content[0]!.text, /"limit" must be a positive whole number/);
  });
});
