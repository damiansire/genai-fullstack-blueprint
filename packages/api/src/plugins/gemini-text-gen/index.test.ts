// Stability: 1 - Experimental (node:test)
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from '../../core/ApiError.js';
import { TransportHttpError } from '../../infrastructure/http/resilient-transport.js';
import { ModelStrategy, modelId, configSchema } from './index.js';

const KEY = 'test-gemini-key';

/** The gateway passes the id of the caller's own key here. It must never reach Google. */
const CONTEXT = { apiKey: 'API_KEY_1', userId: 'API_KEY_1' };

/** Shape from https://ai.google.dev/api/generate-content#v1beta.GenerateContentResponse */
const ANSWER = {
  candidates: [
    {
      content: { parts: [{ text: 'Hello ' }, { text: 'there' }], role: 'model' },
      finishReason: 'STOP',
      index: 0,
    },
  ],
  usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 6, totalTokenCount: 10 },
  modelVersion: 'gemini-3.5-flash-lite',
};

function mockGoogle(status: number, body: unknown) {
  return mock.method(
    globalThis,
    'fetch',
    async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }),
  );
}

describe('gemini-text-gen plugin', () => {
  const realKey = process.env['GEMINI_API_KEY'];

  beforeEach(() => {
    process.env['GEMINI_API_KEY'] = KEY;
  });

  afterEach(() => {
    mock.restoreAll();
    if (realKey === undefined) delete process.env['GEMINI_API_KEY'];
    else process.env['GEMINI_API_KEY'] = realKey;
  });

  it('exposes the plugin contract the loader requires', () => {
    assert.equal(modelId, 'gemini-text-gen');
    assert.deepEqual(configSchema.required, ['prompt']);
    assert.equal(typeof ModelStrategy, 'function');
  });

  it('sends GEMINI_API_KEY in a header, never in the URL, and never the gateway key id', async () => {
    const google = mockGoogle(200, ANSWER);

    await new ModelStrategy().process({ prompt: 'hi' }, CONTEXT);

    const [url, init] = google.mock.calls[0]!.arguments;
    assert.equal(
      url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    assert.equal(new Headers(init.headers).get('x-goog-api-key'), KEY);
    assert.doesNotMatch(JSON.stringify([url, init]), /API_KEY_1/);
  });

  it('sends the prompt and the limits, without the parameters Google deprecated', async () => {
    const google = mockGoogle(200, ANSWER);
    const oldClient = { prompt: 'hi', maxTokens: 50, temperature: 0.7, topP: 0.9, topK: 40 };

    await new ModelStrategy().process({ ...oldClient, stopSequences: ['END'] }, CONTEXT);

    assert.deepEqual(JSON.parse(String(google.mock.calls[0]!.arguments[1].body)), {
      contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
      generationConfig: { maxOutputTokens: 50, stopSequences: ['END'] },
    });
  });

  it('returns the text and the token usage that Gemini reports', async () => {
    mockGoogle(200, ANSWER);

    const output = await new ModelStrategy().process({ prompt: 'hi' }, CONTEXT);

    assert.deepEqual(output.result, {
      text: 'Hello there',
      finishReason: 'STOP',
      usage: { promptTokens: 4, completionTokens: 6, totalTokens: 10 },
    });
    assert.equal(output.metadata?.usageMetadata?.totalTokenCount, 10);
    assert.equal(output.metadata?.modelVersion, 'gemini-3.5-flash-lite');
  });

  it('counts thinking tokens as output and leaves thoughts out of the text', async () => {
    mockGoogle(200, {
      candidates: [
        {
          content: { parts: [{ text: 'let me think', thought: true }, { text: 'Hi' }] },
          finishReason: 'MAX_TOKENS',
        },
      ],
      usageMetadata: {
        promptTokenCount: 4,
        candidatesTokenCount: 1,
        thoughtsTokenCount: 20,
        totalTokenCount: 25,
      },
    });

    const { result } = await new ModelStrategy().process({ prompt: 'hi' }, CONTEXT);

    assert.equal(result.text, 'Hi');
    assert.equal(result.finishReason, 'MAX_TOKENS');
    assert.deepEqual(result.usage, { promptTokens: 4, completionTokens: 21, totalTokens: 25 });
  });

  for (const [name, value] of [
    ['missing', undefined],
    ['empty', ''],
    ['the sample value of env.example', 'your-gemini-api-key-here'],
    ['the sample value of the README', 'YOUR_API_KEY_HERE'],
  ] as const) {
    it(`says GEMINI_API_KEY is missing and calls nobody when it is ${name}`, async () => {
      if (value === undefined) delete process.env['GEMINI_API_KEY'];
      else process.env['GEMINI_API_KEY'] = value;
      const google = mockGoogle(200, ANSWER);

      await assert.rejects(new ModelStrategy().process({ prompt: 'hi' }, CONTEXT), (error) => {
        assert.ok(error instanceof ApiError);
        assert.equal(error.statusCode, 503);
        assert.match(error.message, /GEMINI_API_KEY is missing/);
        return true;
      });
      assert.equal(google.mock.callCount(), 0);
    });
  }

  it('explains a blocked prompt, which comes back without candidates', async () => {
    mockGoogle(200, {
      promptFeedback: { blockReason: 'PROHIBITED_CONTENT' },
      usageMetadata: { promptTokenCount: 4, totalTokenCount: 4 },
    });

    await assert.rejects(new ModelStrategy().process({ prompt: 'hi' }, CONTEXT), {
      statusCode: 422,
      message: 'Gemini blocked this prompt (PROHIBITED_CONTENT).',
    });
  });

  it('explains an answer without text', async () => {
    mockGoogle(200, { candidates: [{ content: { role: 'model' }, finishReason: 'MAX_TOKENS' }] });

    await assert.rejects(new ModelStrategy().process({ prompt: 'hi' }, CONTEXT), {
      statusCode: 502,
      message: 'Gemini returned no text (finish reason: MAX_TOKENS).',
    });
  });

  it('keeps the key out of an error that quotes it', async () => {
    mockGoogle(403, {
      error: {
        code: 403,
        message: `Permission denied: Consumer 'api_key:${KEY}' has been suspended.`,
        status: 'PERMISSION_DENIED',
      },
    });

    await assert.rejects(new ModelStrategy().process({ prompt: 'hi' }, CONTEXT), (error) => {
      assert.ok(error instanceof TransportHttpError);
      assert.equal(error.status, 403);
      assert.match(error.message, /PERMISSION_DENIED/);
      assert.doesNotMatch(error.message + error.bodyText + error.stack, new RegExp(KEY));
      return true;
    });
  });
});
