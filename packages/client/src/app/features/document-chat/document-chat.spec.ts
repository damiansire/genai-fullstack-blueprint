import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { API_CONFIG } from '../../core/tokens/api-config';
import { DocumentChat } from './document-chat';

/**
 * Nothing reads the document on this page: only the question reaches the model.
 * These render the real template, with the child components left as plain
 * elements, so neither notice can be dropped without a test failing.
 */
describe('Doc Chat says that it does not read the document', () => {
  let fixture: ComponentFixture<DocumentChat>;
  let page: HTMLElement;
  const gateway = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(
        'data: {"text":"Tenants are "}\n\ndata: {"text":"kept apart."}\n\ndata: [DONE]\n\n',
      ),
  );

  beforeEach(() => {
    gateway.mockClear();
    vi.stubGlobal('fetch', gateway);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: API_CONFIG, useValue: { baseUrl: 'http://gateway.test/api' } }],
    });
    TestBed.overrideComponent(DocumentChat, {
      set: {
        template: readFileSync(join(import.meta.dirname, 'document-chat.html'), 'utf8'),
        templateUrl: undefined,
        styleUrl: undefined,
        imports: [FormsModule],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    fixture = TestBed.createComponent(DocumentChat);
    fixture.detectChanges();
    page = fixture.nativeElement as HTMLElement;
  });

  afterEach(() => vi.unstubAllGlobals());

  const notices = () => [...page.querySelectorAll('[role="note"]')].map((e) => e.textContent);

  function expectNoClaims() {
    expect(page.textContent).not.toMatch(
      /\brag\b|verified|enterprise|embedding|vector|semantic|ingest|reference|score|about the document/i,
    );
  }

  it('before an answer', () => {
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toMatch(/stays in your browser and nothing reads it/i);
    expectNoClaims();
  });

  it('once a file is chosen, without showing any content for it', () => {
    fixture.componentInstance.selectedDocument.set(new File(['secret'], 'contract.pdf'));
    fixture.detectChanges();

    const panel = page.querySelector('.document-content-area')?.textContent;
    expect(panel).toMatch(/contract\.pdf.*stays in your browser\. Nothing reads it\./);
    expectNoClaims();
  });

  it('after an answer, which shows once and only had the question', async () => {
    const chat = fixture.componentInstance;
    chat.selectedDocument.set(new File(['secret'], 'contract.pdf'));
    chat.prompt.set('How are tenants kept apart?');
    chat.onSubmit();
    await vi.waitFor(() => expect(chat.activeResponse()).not.toBeNull());
    await vi.waitFor(() => expect(chat.isLoading()).toBe(false));
    fixture.detectChanges();

    const sent = JSON.parse(String(gateway.mock.calls[0]![1].body));
    expect(sent.prompt).toBe('How are tenants kept apart?');
    expect(page.querySelector('app-model-response')?.textContent).toMatch(
      /Tenants are kept apart\./,
    );
    expect(page.querySelector('app-model-response')).toHaveProperty('isStreaming', false);
    expect(notices()).toHaveLength(2);
    expect(notices()[1]).toMatch(/does not use any document/i);
    expectNoClaims();
  });
});
