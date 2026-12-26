import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { API_CONFIG } from '../core/tokens/api-config';
import { DocumentChat } from './document-chat/document-chat';
import { TextModel } from './text-model/text-model';

/**
 * Text Generation and Doc Chat read the same stream service, so what one page
 * leaves there is what the other one shows. Only the classes matter here: the
 * templates are left out.
 */
describe('the stream of a page stays on that page', () => {
  const gateway = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

  const askOnTextGeneration = (page: TextModel) => {
    page.textModel.update((model) => ({ ...model, prompt: 'hi' }));
    page.onSubmit();
  };
  const askOnDocChat = (page: DocumentChat) => {
    page.prompt.set('hi');
    page.onSubmit();
  };

  beforeEach(() => {
    gateway.mockReset();
    vi.stubGlobal('fetch', gateway);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_CONFIG, useValue: { baseUrl: 'http://gateway.test/api' } },
      ],
    });
    for (const page of [TextModel, DocumentChat] as Type<TextModel | DocumentChat>[]) {
      TestBed.overrideComponent(page, {
        set: { template: '', templateUrl: undefined, styleUrl: undefined, imports: [] },
      });
    }
  });

  afterEach(() => vi.unstubAllGlobals());

  function both(name: string, run: (first: () => Shown, second: () => Shown) => Promise<void>) {
    it(`${name}: from Text Generation to Doc Chat`, () =>
      run(
        () => open(TextModel, askOnTextGeneration),
        () => open(DocumentChat),
      ));
    it(`${name}: from Doc Chat to Text Generation`, () =>
      run(
        () => open(DocumentChat, askOnDocChat),
        () => open(TextModel),
      ));
  }

  type Shown = { page: TextModel | DocumentChat; leave: () => void };
  function open<T extends TextModel | DocumentChat>(type: Type<T>, ask?: (page: T) => void): Shown {
    const fixture = TestBed.createComponent(type);
    ask?.(fixture.componentInstance);
    return { page: fixture.componentInstance, leave: () => fixture.destroy() };
  }

  function expectNothingShown({ page }: Shown) {
    expect(page.activeResponse()).toBeNull();
    expect(page.activeError()).toBeNull();
    expect(page.isLoading()).toBe(false);
  }

  both('an answer', async (first, second) => {
    gateway.mockResolvedValue(new Response('data: {"text":"Hello"}\n\ndata: [DONE]\n\n'));
    const left = first();
    await vi.waitFor(() => expect(left.page.activeResponse()).not.toBeNull());
    left.leave();
    expectNothingShown(second());
  });

  both('an error', async (first, second) => {
    gateway.mockResolvedValue(
      new Response('event: error\ndata: {"message":"GEMINI_API_KEY is missing."}\n\n'),
    );
    const left = first();
    await vi.waitFor(() => expect(left.page.activeError()).toBe('GEMINI_API_KEY is missing.'));
    left.leave();
    expectNothingShown(second());
  });

  both('a stream that is still open', async (first, second) => {
    let server!: ReadableStreamDefaultController<Uint8Array>;
    gateway.mockImplementation(async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => void (server = controller),
      });
      init.signal!.addEventListener('abort', () =>
        server.error(new DOMException('The user aborted a request.', 'AbortError')),
      );
      return new Response(body);
    });
    const left = first();
    await vi.waitFor(() => expect(gateway).toHaveBeenCalledOnce());
    server.enqueue(new TextEncoder().encode('data: {"text":"Hel"}\n\n'));
    await vi.waitFor(() => expect(left.page.activeResponse()).not.toBeNull());

    left.leave();
    expect(gateway.mock.calls[0]![1].signal!.aborted).toBe(true);
    const entered = second();
    expectNothingShown(entered);
    // Long enough for a frame that was already scheduled to write its text.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expectNothingShown(entered);
  });
});
