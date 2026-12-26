// Stability: 1 - Experimental (node:test)
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ModelStrategy, modelId, configSchema } from './index.js';
import { ApiError } from '../../core/ApiError.js';
import { logger } from '../../core/logger.js';

function fakeResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

const VALID_PNG_BASE64 = Buffer.from('fake-png-bytes').toString('base64');

describe('gemini-image-gen plugin — request-side multimodal input validation', () => {
  const realFetch = globalThis.fetch;
  const realKey = process.env['GEMINI_API_KEY'];

  beforeEach(() => {
    process.env['GEMINI_API_KEY'] = 'test-key';
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env['GEMINI_API_KEY'];
    else process.env['GEMINI_API_KEY'] = realKey;
  });

  it('exposes the plugin contract the loader requires', () => {
    assert.equal(modelId, 'gemini-image-gen');
    assert.equal(typeof configSchema, 'object');
    assert.equal(typeof ModelStrategy, 'function');
  });

  it('rejects an inputImages entry with a disallowed MIME type, without calling Gemini', async () => {
    const fetchMock = mock.fn(async () => fakeResponse(200, { candidates: [] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const strategy = new ModelStrategy();
    await assert.rejects(
      () =>
        strategy.process(
          {
            prompt: 'edit this',
            inputImages: [{ data: VALID_PNG_BASE64, mimeType: 'application/pdf' }],
          },
          {},
        ),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /mimeType must be one of/);
        return true;
      },
    );
    assert.equal(
      fetchMock.mock.callCount(),
      0,
      'invalid input must fail before hitting the network',
    );
  });

  it('rejects an inputImages entry whose base64 data exceeds the 10MB decoded limit', async () => {
    const fetchMock = mock.fn(async () => fakeResponse(200, { candidates: [] }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // ~10.5MB of base64 chars, well past the ~10MB decoded bound.
    const oversized = 'A'.repeat(Math.ceil((10.5 * 1024 * 1024 * 4) / 3));

    const strategy = new ModelStrategy();
    await assert.rejects(
      () =>
        strategy.process(
          { prompt: 'edit this', inputImages: [{ data: oversized, mimeType: 'image/png' }] },
          {},
        ),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /exceeds the 10MB/);
        return true;
      },
    );
    assert.equal(fetchMock.mock.callCount(), 0);
  });

  it('rejects data that is not valid base64 (e.g. a data: URI prefix or raw text)', async () => {
    const strategy = new ModelStrategy();
    await assert.rejects(
      () =>
        strategy.process(
          {
            prompt: 'edit this',
            inputImages: [{ data: 'data:image/png;base64,AAA', mimeType: 'image/png' }],
          },
          {},
        ),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.match(err.message, /valid base64/);
        return true;
      },
    );
  });

  it('rejects more than 5 input images', async () => {
    const strategy = new ModelStrategy();
    const inputImages = Array.from({ length: 6 }, () => ({
      data: VALID_PNG_BASE64,
      mimeType: 'image/png' as const,
    }));

    await assert.rejects(
      () => strategy.process({ prompt: 'compose these', inputImages }, {}),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.match(err.message, /cannot contain more than 5 images/);
        return true;
      },
    );
  });

  it('accepts well-formed inputImages and proceeds to call Gemini', async () => {
    const fetchMock = mock.fn(async () =>
      fakeResponse(200, {
        candidates: [
          { content: { parts: [{ inlineData: { data: 'b64', mimeType: 'image/png' } }] } },
        ],
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const strategy = new ModelStrategy();
    const output = await strategy.process(
      { prompt: 'edit this', inputImages: [{ data: VALID_PNG_BASE64, mimeType: 'image/png' }] },
      {},
    );

    assert.equal(fetchMock.mock.callCount(), 1);
    assert.equal(output.result.images.length, 1);
  });

  it('is a no-op when inputImages is omitted (text-to-image path unaffected)', async () => {
    const image = { data: 'b64', mimeType: 'image/png' };
    const fetchMock = mock.fn(async () =>
      fakeResponse(200, { candidates: [{ content: { parts: [{ inlineData: image }] } }] }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const strategy = new ModelStrategy();
    const output = await strategy.process({ prompt: 'a cat riding a bike' }, {});
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.deepEqual(output.result.images, [image]);
  });
});

describe('gemini-image-gen plugin — the call to Google', () => {
  const KEY = 'test-gemini-key';
  const realKey = process.env['GEMINI_API_KEY'];

  beforeEach(() => {
    process.env['GEMINI_API_KEY'] = KEY;
  });

  afterEach(() => {
    mock.restoreAll();
    if (realKey === undefined) delete process.env['GEMINI_API_KEY'];
    else process.env['GEMINI_API_KEY'] = realKey;
  });

  function mockGoogle(status: number, body: unknown) {
    return mock.method(globalThis, 'fetch', async (_url: string, _init: RequestInit) =>
      fakeResponse(status, body),
    );
  }

  const ANSWER = {
    candidates: [
      {
        content: {
          parts: [
            { text: 'let me sketch it', thought: true },
            { inlineData: { data: 'ZHJhZnQ=', mimeType: 'image/png' }, thought: true },
            { text: 'A red bicycle.' },
            { inlineData: { data: 'ZmluYWw=', mimeType: 'image/jpeg' } },
          ],
          role: 'model',
        },
        finishReason: 'STOP',
      },
    ],
  };

  it('asks the current model in the documented format, with the key in a header', async () => {
    const google = mockGoogle(200, ANSWER);

    await new ModelStrategy().process(
      { prompt: 'a red bicycle', aspectRatio: '16:9', responseModalities: ['Image', 'Text'] },
      {},
    );

    const [url, init] = google.mock.calls[0]!.arguments;
    assert.equal(
      url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-image:generateContent',
    );
    assert.equal(new Headers(init.headers).get('x-goog-api-key'), KEY);
    assert.deepEqual(JSON.parse(String(init.body)), {
      contents: [{ role: 'user', parts: [{ text: 'a red bicycle' }] }],
      generationConfig: {
        imageConfig: { aspectRatio: '16:9' },
        responseModalities: ['IMAGE', 'TEXT'],
      },
    });
  });

  it('returns the image and its text, without the drafts of a model that thinks', async () => {
    mockGoogle(200, ANSWER);

    const { result } = await new ModelStrategy().process({ prompt: 'a red bicycle' }, {});

    assert.deepEqual(result, {
      images: [{ data: 'ZmluYWw=', mimeType: 'image/jpeg' }],
      text: 'A red bicycle.',
    });
  });

  it('explains a blocked prompt, which comes back without candidates', async () => {
    mockGoogle(200, { promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } });

    await assert.rejects(new ModelStrategy().process({ prompt: 'a red bicycle' }, {}), {
      statusCode: 422,
      message: 'Gemini blocked this prompt (PROHIBITED_CONTENT).',
    });
  });

  it('explains an answer without an image, with the reason that Gemini gives', async () => {
    mockGoogle(200, { candidates: [{ finishReason: 'IMAGE_SAFETY' }] });
    await assert.rejects(new ModelStrategy().process({ prompt: 'a red bicycle' }, {}), {
      statusCode: 502,
      message: 'Gemini returned no image (finish reason: IMAGE_SAFETY).',
    });

    mock.restoreAll();
    mockGoogle(200, {
      candidates: [{ content: { parts: [{ text: 'I cannot draw that.' }] }, finishReason: 'STOP' }],
    });
    await assert.rejects(new ModelStrategy().process({ prompt: 'a red bicycle' }, {}), {
      message: 'Gemini returned no image (finish reason: STOP). It answered: I cannot draw that.',
    });
  });

  it('accepts text alone when only text was asked for', async () => {
    mockGoogle(200, { candidates: [{ content: { parts: [{ text: 'A red bicycle.' }] } }] });

    const { result } = await new ModelStrategy().process(
      { prompt: 'a red bicycle', responseModalities: ['Text'] },
      {},
    );

    assert.deepEqual(result, { images: [], text: 'A red bicycle.' });
  });

  for (const [name, value] of [
    ['missing', undefined],
    ['the sample value of env.example', 'your-gemini-api-key-here'],
  ] as const) {
    it(`says GEMINI_API_KEY is missing and calls nobody when it is ${name}`, async () => {
      if (value === undefined) delete process.env['GEMINI_API_KEY'];
      else process.env['GEMINI_API_KEY'] = value;
      const google = mockGoogle(200, ANSWER);

      await assert.rejects(
        new ModelStrategy().process({ prompt: 'a red bicycle' }, {}),
        (error) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.statusCode, 503);
          assert.match(error.message, /GEMINI_API_KEY is missing/);
          return true;
        },
      );
      assert.equal(google.mock.callCount(), 0);
    });
  }

  it('keeps the key out of the error and of the log when Google quotes it', async () => {
    mockGoogle(403, {
      error: { code: 403, message: `Consumer 'api_key:${KEY}' has been suspended.` },
    });
    const log = mock.method(logger, 'error', () => {});

    const thrown: unknown = await new ModelStrategy()
      .process({ prompt: 'a red bicycle' }, {})
      .catch((reason: unknown) => reason);

    for (const error of [thrown, log.mock.calls[0]!.arguments[2]]) {
      assert.ok(error instanceof Error);
      assert.match(error.message, /api_key:\[redacted\]/);
      assert.doesNotMatch(`${error.message} ${error.stack}`, new RegExp(KEY));
    }
  });
});
