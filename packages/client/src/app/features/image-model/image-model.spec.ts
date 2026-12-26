import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApplicationRef, CUSTOM_ELEMENTS_SCHEMA, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { API_CONFIG } from '../../core/tokens/api-config';
import { ImageModelResponse } from './components/image-model-response/image-model-response';
import { ImageModel } from './image-model';

const INVOKE_URL = 'http://localhost:3000/api/models/google-vision-ocr/invoke';

/**
 * External templateUrl components do not compile under this JIT setup (see
 * AGENTS.md), so the class is driven directly and the test reads what the
 * template binds to.
 */
describe('ImageModel (OCR page)', () => {
  let page: ImageModel;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_CONFIG, useValue: { baseUrl: 'http://localhost:3000/api' } },
      ],
    });
    page = TestBed.runInInjectionContext(() => new ImageModel());
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  function submitImage() {
    page.requestParams.set({
      file: new File([new Uint8Array([1, 2, 3])], 'photo.png', { type: 'image/png' }),
      params: page.imageModel(),
    });
    TestBed.tick();
    return http.expectOne(INVOKE_URL);
  }

  it('exposes the response once the gateway answers', async () => {
    const request = submitImage();
    expect(page.response()).toBeNull();

    request.flush({ success: true, data: { result: { text: 'Invoice 12345' } } });
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.response()?.data.result.text).toBe('Invoice 12345');
  });

  it('leaves the loading state and stays readable when the request is rejected', async () => {
    submitImage().flush('too large', { status: 413, statusText: 'Payload Too Large' });
    await TestBed.inject(ApplicationRef).whenStable();

    expect(page.imageModelResource.isLoading()).toBe(false);
    expect(page.imageModelResource.error()?.message).toContain('413');
    expect(page.response()).toBeNull();
  });
});

/**
 * The plugin behind this page is simulated: no model reads the image. These
 * render the real templates, with the child components left as plain elements,
 * so the notice cannot be dropped from either place without a test failing.
 */
describe('Image OCR page says its results are samples', () => {
  const PAGE_DIR = join(process.cwd(), 'src/app/features/image-model');

  function render(component: Type<unknown>, templateFile: string): HTMLElement {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_CONFIG, useValue: { baseUrl: 'http://localhost:3000/api' } },
      ],
    });
    TestBed.overrideComponent(component, {
      set: {
        template: readFileSync(join(PAGE_DIR, templateFile), 'utf8'),
        templateUrl: undefined,
        styleUrl: undefined,
        imports: [],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
    const fixture = TestBed.createComponent(component);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('before a run, next to the form', () => {
    const page = render(ImageModel, 'image-model.html');

    expect(page.querySelector('[role="note"]')?.textContent).toMatch(/no model reads your image/i);
    expect(page.textContent).not.toMatch(/google|extract/i);
  });

  it('after a run, next to the text', () => {
    const card = render(
      ImageModelResponse,
      'components/image-model-response/image-model-response.html',
    );

    expect(card.querySelector('[role="note"]')?.textContent).toMatch(/sample text/i);
    expect(card.textContent).not.toMatch(/extracted|detected/i);
  });
});
