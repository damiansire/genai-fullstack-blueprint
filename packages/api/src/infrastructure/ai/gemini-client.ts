import { ApiError } from '../../core/ApiError.js';
import {
  resilientTransport,
  TransportHttpError,
  type ResponseValidator,
} from '../http/resilient-transport.js';

const BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * The sample value of env.example counts as missing: the start scripts load
 * that file, so without a .env it would be sent to Google as if it were a key.
 */
function readApiKey(): string {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey || /^your[-_]/i.test(apiKey)) {
    throw ApiError.serviceUnavailable(
      'GEMINI_API_KEY is missing. Set it in the .env file of the server and restart the API.',
    );
  }
  return apiKey;
}

/**
 * Provider errors are logged and some routes return them, and Google can quote
 * the key in one (a suspended key comes back as `api_key:<the key>`).
 */
function withoutKey(error: unknown, apiKey: string): unknown {
  const redact = (text: string) => text.replaceAll(apiKey, '[redacted]');

  if (error instanceof TransportHttpError) {
    return new TransportHttpError(
      error.status,
      redact(error.bodyText),
      error.isRetryable,
      error.retryAfterMs,
    );
  }
  if (error instanceof Error && error.message.includes(apiKey)) {
    return new Error(redact(error.message));
  }
  return error;
}

/**
 * Calls Gemini's `generateContent`. Every Gemini plugin goes through here, so
 * the key is read, sent and kept out of errors in one place only.
 */
export async function generateContent<T>(
  model: string,
  request: object,
  responseSchema: ResponseValidator<T>,
): Promise<T> {
  const apiKey = readApiKey();

  try {
    return await resilientTransport.fetchJson(
      `${BASE_URL}/${model}:generateContent`,
      {
        method: 'POST',
        // In a header and not in the URL, which proxies and logs keep.
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(request),
      },
      responseSchema,
    );
  } catch (error) {
    throw withoutKey(error, apiKey);
  }
}
