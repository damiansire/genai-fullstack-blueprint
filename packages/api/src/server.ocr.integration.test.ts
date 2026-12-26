// Integration test for the Image OCR request, over real HTTP and against the REAL
// google-vision-ocr plugin and schema. Only its provider call is mocked.
//
// The multipart suite next to this one uses a model with text fields only, so it
// never saw that a form sends '10' and 'true' where the OCR schema declares a
// number and a boolean: every request from the OCR page was rejected with a 400.
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';

const KEY = 'ocr-itest';
const FAILING_MODEL_ID = 'itest-failing-provider';

process.env['DB_PATH'] = ':memory:';
process.env['PORT'] = '0';
process.env['NODE_ENV'] = 'test';
process.env['API_KEY_1'] = `${KEY}:read,write`;

// Imported after the env is set: `config` snapshots these values at load time.
const { Server } = await import('./server.ts');
const { modelFactory } = await import('./infrastructure/ai/factory.ts');
const { schemaRegistry } = await import('./infrastructure/ai/registry.ts');
const { shutdownWorkerPools } = await import('./infrastructure/workers/workerPool.ts');

const HEADERS = { connection: 'close', 'x-api-key': KEY } as const;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

interface ErrorBody {
  error: { message: string; statusCode: number };
}

function ocrForm(type: string, params: Record<string, string> = {}): FormData {
  const form = new FormData();
  form.append('imageFile', new Blob([PNG], { type }), 'photo');
  for (const [name, value] of Object.entries(params)) form.append(name, value);
  return form;
}

describe('Image OCR over HTTP', () => {
  let server: InstanceType<typeof Server>;
  let base: string;
  const providerCall = mock.fn(async (..._args: unknown[]) => ({
    text: 'Invoice 12345',
    annotations: [],
    confidence: 0.9,
  }));

  before(async () => {
    modelFactory.register(FAILING_MODEL_ID, () => ({
      process: async () => {
        throw Object.assign(new Error('upstream rejected key sk-live-1234'), { status: 401 });
      },
    }));
    schemaRegistry.register(FAILING_MODEL_ID, { type: 'object', properties: {} });

    server = new Server();
    await server.start();
    base = `http://127.0.0.1:${server.getPort()}`;

    // The plugin is loaded by start(); its class is shared by every instance.
    const strategyClass = Object.getPrototypeOf(modelFactory.create('google-vision-ocr'));
    mock.method(strategyClass, 'simulateGoogleVisionOCRCall', providerCall);
  });

  after(async () => {
    await server.stop();
    await shutdownWorkerPools();
    mock.restoreAll();
  });

  const invoke = (modelId: string, init: RequestInit) =>
    fetch(`${base}/api/models/${modelId}/invoke`, {
      method: 'POST',
      ...init,
      headers: { ...HEADERS, ...init.headers },
    });

  it('takes the form the OCR page sends all the way to the provider call', async () => {
    providerCall.mock.resetCalls();

    const res = await invoke('google-vision-ocr', {
      body: ocrForm('image/png', {
        language: 'es',
        maxResults: '7',
        confidenceThreshold: '0.5',
        includeBoundingBoxes: 'false',
        outputFormat: 'text',
      }),
    });

    assert.equal(res.status, 200);
    const body = (await res.json()) as { data: { result: { text: string } } };
    assert.equal(body.data.result.text, 'Invoice 12345');

    assert.equal(providerCall.mock.callCount(), 1);
    const [params, options] = providerCall.mock.calls[0]!.arguments as [
      { imageFile: { size: number; mimetype: string } },
      Record<string, unknown>,
    ];
    assert.equal(params.imageFile.size, PNG.length);
    assert.equal(params.imageFile.mimetype, 'image/png');
    assert.deepEqual(options, {
      language: 'es',
      maxResults: 7,
      confidenceThreshold: 0.5,
      includeBoundingBoxes: false,
      outputFormat: 'text',
    });
  });

  it('accepts exactly the file types the model declares', async () => {
    providerCall.mock.resetCalls();

    assert.equal((await invoke('google-vision-ocr', { body: ocrForm('image/bmp') })).status, 200);
    assert.equal(providerCall.mock.callCount(), 1);

    for (const type of ['application/pdf', 'application/x-msdownload']) {
      const res = await invoke('google-vision-ocr', { body: ocrForm(type) });
      assert.equal(res.status, 400, `${type} is a bad request, not a server fault`);
      const { error } = (await res.json()) as ErrorBody;
      assert.equal(error.message, `File type ${type} is not allowed`);
    }
    assert.equal(providerCall.mock.callCount(), 1, 'a rejected file never reaches the provider');
  });

  it('answers 400 to a malformed multipart body without the parser text', async () => {
    const truncated =
      '--x\r\nContent-Disposition: form-data; name="imageFile"; filename="a.png"\r\n' +
      'Content-Type: image/png\r\n\r\nabc';
    for (const [contentType, body] of [
      ['multipart/form-data; boundary=x', truncated],
      ['multipart/form-data', 'abc'],
    ] as const) {
      const res = await invoke('google-vision-ocr', {
        headers: { 'content-type': contentType },
        body,
      });
      assert.equal(res.status, 400);
      const { error } = (await res.json()) as ErrorBody;
      assert.equal(error.message, 'Malformed multipart body');
    }
  });

  it('answers 400 to malformed JSON and 413 to a body over the limit', async () => {
    const headers = { 'content-type': 'application/json' };

    const malformed = await invoke(FAILING_MODEL_ID, { headers, body: '{"prompt":' });
    assert.equal(malformed.status, 400);
    assert.equal(
      ((await malformed.json()) as ErrorBody).error.message,
      'Invalid JSON in request body',
    );

    const tooLarge = await invoke(FAILING_MODEL_ID, {
      headers,
      body: JSON.stringify({ prompt: 'a'.repeat(10 * 1024 * 1024) }),
    });
    assert.equal(tooLarge.status, 413);
    assert.equal(((await tooLarge.json()) as ErrorBody).error.message, 'request entity too large');
  });

  it('answers a generic 500 to an unexpected error, even one that carries a 4xx status', async () => {
    const res = await invoke(FAILING_MODEL_ID, {
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });

    assert.equal(res.status, 500);
    const text = await res.text();
    assert.equal((JSON.parse(text) as ErrorBody).error.message, 'Internal Server Error');
    assert.ok(!text.includes('sk-live-1234'), 'the provider text stays in the log');
  });
});
