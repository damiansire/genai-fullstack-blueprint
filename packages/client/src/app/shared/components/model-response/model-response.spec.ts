import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIGNAL, signalSetFn } from '@angular/core/primitives/signals';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ModelResponse } from './model-response';

/** Renders the real template: every page that streams an answer goes through it. */
describe('ModelResponse with a streamed answer', () => {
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
