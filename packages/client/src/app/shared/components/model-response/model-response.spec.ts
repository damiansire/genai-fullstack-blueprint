import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIGNAL, signalSetFn } from '@angular/core/primitives/signals';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ModelResponse } from './model-response';

/** Renders the real template: every page that shows an answer goes through it. */
describe('ModelResponse', () => {
  let fixture: ComponentFixture<ModelResponse>;
  let view: HTMLElement;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.overrideComponent(ModelResponse, {
      set: {
        template: readFileSync(join(import.meta.dirname, 'model-response.html'), 'utf8'),
        templateUrl: undefined,
        styleUrl: undefined,
      },
    });
    fixture = TestBed.createComponent(ModelResponse);
    view = fixture.nativeElement as HTMLElement;
  });

  // The JIT test setup does not register signal inputs, so setInput() cannot write them.
  function show(isStreaming: boolean) {
    const inputs = fixture.componentInstance;
    signalSetFn(inputs.streamText[SIGNAL], 'Hello');
    signalSetFn(inputs.response[SIGNAL], { success: true, data: { result: { text: 'Hello' } } });
    signalSetFn(inputs.isStreaming[SIGNAL], isStreaming);
    fixture.detectChanges();
  }

  it('draws nothing until there is something to show', () => {
    fixture.detectChanges();
    expect(view.childElementCount).toBe(0);

    signalSetFn(fixture.componentInstance.loading[SIGNAL], true);
    fixture.detectChanges();
    expect(view.querySelector('.loading-state')).not.toBeNull();

    signalSetFn(fixture.componentInstance.loading[SIGNAL], false);
    signalSetFn(fixture.componentInstance.error[SIGNAL], 'GEMINI_API_KEY is missing.');
    fixture.detectChanges();
    expect(view.querySelector('.error-state')?.textContent).toContain('GEMINI_API_KEY is missing.');

    signalSetFn(fixture.componentInstance.error[SIGNAL], null);
    fixture.detectChanges();
    expect(view.childElementCount).toBe(0);
  });

  it('shows the live view alone while the stream is open', () => {
    show(true);
    expect(view.querySelector('.streaming-badge')).not.toBeNull();
    expect(view.querySelector('.streaming-text')?.textContent).toBe('Hello');
    expect(view.querySelector('.response-state')).toBeNull();
  });

  it('replaces it with the response when the stream ends', () => {
    show(true);
    show(false);
    expect(view.querySelector('.streaming-state')).toBeNull();
    expect(view.querySelector('.response-state')).not.toBeNull();
  });
});
