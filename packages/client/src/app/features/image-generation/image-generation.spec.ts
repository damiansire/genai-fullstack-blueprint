import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApplicationRef, ErrorHandler, NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { API_CONFIG } from '../../core/tokens/api-config';
import { ImageGeneration } from './image-generation';

const INVOKE_URL = 'http://gateway.test/api/models/gemini-image-gen/invoke';
const MISSING_KEY = 'GEMINI_API_KEY is missing. Set it in the .env file of the server.';

/** What the template hands to <app-model-response>, left as a plain element here. */
type Panel = HTMLElement & { loading: boolean; error: string | null; response: unknown };

/**
 * Renders the real template, because the page used to break there: reading the
 * failed request from it threw, and the panel stayed on "Generating...".
 */
describe('ImageGeneration page', () => {
  let fixture: ComponentFixture<ImageGeneration>;
  let http: HttpTestingController;
  let handleError: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    handleError = vi.fn();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_CONFIG, useValue: { baseUrl: 'http://gateway.test/api' } },
        { provide: ErrorHandler, useValue: { handleError } },
      ],
    });
    TestBed.overrideComponent(ImageGeneration, {
      set: {
        template: readFileSync(join(import.meta.dirname, 'image-generation.html'), 'utf8'),
        templateUrl: undefined,
        styleUrl: undefined,
        imports: [],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
    fixture = TestBed.createComponent(ImageGeneration);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    expect(handleError, 'the template threw').not.toHaveBeenCalled();
    http.verify();
  });

  const settle = () => TestBed.inject(ApplicationRef).whenStable();
  const panel = () =>
    (fixture.nativeElement as HTMLElement).querySelector<Panel>('app-model-response')!;

  function generate() {
    fixture.componentInstance.requestParams.set({
      prompt: 'a red bicycle',
      aspectRatio: '16:9',
      responseModalities: ['Image', 'Text'],
    });
    fixture.detectChanges();
    return http.expectOne(INVOKE_URL);
  }

  it('stops loading and shows what the gateway says went wrong', async () => {
    const request = generate();
    await vi.waitFor(() => expect(panel().loading).toBe(true));

    request.flush(
      { error: { message: MISSING_KEY, statusCode: 503 } },
      { status: 503, statusText: 'Service Unavailable' },
    );
    await settle();

    expect(panel().loading).toBe(false);
    expect(panel().error).toBe(MISSING_KEY);
    expect(panel().response).toBeNull();
  });

  it('says which permission the gateway key needs, and where to add it', async () => {
    generate().flush(
      {
        success: false,
        error: 'Forbidden',
        message:
          "Access to model 'gemini-image-gen' requires 'premium' tier. Your current tier is 'free'.",
      },
      { status: 403, statusText: 'Forbidden' },
    );
    await settle();

    expect(panel().error).toMatch(/needs the premium permission.*\.env file.*:read,write,premium/);
  });

  it('keeps the message of a 403 that has another reason', async () => {
    const reason = 'Request blocked by AI Safety Firewall (Policy Violation)';
    generate().flush(
      { error: 'Forbidden', message: reason, code: 'ERR_AI_SAFETY_VIOLATION' },
      { status: 403, statusText: 'Forbidden' },
    );
    await settle();

    expect(panel().error).toBe(reason);
  });

  it('sends the same request again on retry, and shows the image that comes back', async () => {
    const first = generate();
    first.flush(null, { status: 500, statusText: 'Internal Server Error' });
    await settle();

    panel().dispatchEvent(new CustomEvent('retry'));
    fixture.detectChanges();
    const second = http.expectOne(INVOKE_URL);
    expect(second.request.body).toEqual(first.request.body);
    expect(panel().loading).toBe(true);
    expect(panel().error).toBeNull();
    second.flush({
      success: true,
      data: { result: { images: [{ data: 'aW1n', mimeType: 'image/jpeg' }] } },
    });
    await settle();

    expect(panel().error).toBeNull();
    const image = panel().querySelector('img');
    expect(image?.src).toBe('data:image/jpeg;base64,aW1n');
    // Its own shape decides the size: a fixed one squashes every other ratio.
    expect(image?.matches('[style], [width], [height]')).toBe(false);
    expect(panel().querySelector<HTMLAnchorElement>('a[download]')?.download).toBe(
      'gemini-generated-1.jpeg',
    );
  });
});
