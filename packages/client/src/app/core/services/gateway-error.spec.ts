import { describe, it, expect } from 'vitest';
import { HttpErrorResponse } from '@angular/common/http';
import { gatewayErrorMessage } from './gateway-error';

const failed = (error: unknown) =>
  new HttpErrorResponse({ status: 403, statusText: 'Forbidden', url: '/api/models', error });

describe('gatewayErrorMessage', () => {
  it('reads the message of the error handler and of the guards before it', () => {
    expect(gatewayErrorMessage(failed({ error: { message: 'No key.' } }))).toBe('No key.');
    expect(gatewayErrorMessage(failed({ error: 'Forbidden', message: 'Needs premium.' }))).toBe(
      'Needs premium.',
    );
  });

  it('falls back to the message of the failure when the body does not explain it', () => {
    for (const body of [null, '<html>', { error: 'Forbidden' }, { error: { message: '' } }]) {
      expect(gatewayErrorMessage(failed(body))).toMatch(/403 Forbidden/);
    }
    expect(gatewayErrorMessage(new Error('broken'))).toBe('broken');
  });

  it('has nothing to say without an error', () => {
    expect(gatewayErrorMessage(undefined)).toBeNull();
  });
});
