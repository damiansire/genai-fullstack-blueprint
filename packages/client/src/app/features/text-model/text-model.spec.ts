import { describe, it, expect, afterEach, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { API_CONFIG } from '../../core/tokens/api-config';
import { TextModel } from './text-model';

/**
 * External templateUrl components do not compile under this JIT setup (see
 * AGENTS.md), so the class is driven directly and the test reads what the
 * template binds to.
 */
describe('TextModel (Text Generation page)', () => {
  afterEach(() => vi.unstubAllGlobals());

  function submitPrompt(sse: string) {
    const gateway = vi.fn(async (_url: string, _init: RequestInit) => new Response(sse));
    vi.stubGlobal('fetch', gateway);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_CONFIG, useValue: { baseUrl: 'http://gateway.test/api' } },
      ],
    });
    const page = TestBed.runInInjectionContext(() => new TextModel());

    page.textModel.set({ prompt: 'hi', maxTokens: 256 });
    page.onSubmit();
    return { page, gateway };
  }

  it('asks the Gemini plugin and shows why it could not answer', async () => {
    const reason = 'GEMINI_API_KEY is missing.';
    const { page, gateway } = submitPrompt(
      `event: error\ndata: ${JSON.stringify({ message: reason })}\n\n`,
    );

    await vi.waitFor(() => expect(page.activeError()).toBe(reason));
    expect(page.isLoading()).toBe(false);
    expect(page.shouldShowResponse()).toBe(true);
    const [url, init] = gateway.mock.calls[0]!;
    expect(url).toBe('http://gateway.test/api/models/gemini-text-gen/stream');
    expect(JSON.parse(String(init.body))).toEqual({ prompt: 'hi', maxTokens: 256, stream: true });
  });
});
