import { HttpErrorResponse } from '@angular/common/http';
import { z } from 'zod';

/** The error handler answers `{ error: { message } }`, the guards before it `{ error, message }`. */
const gatewayErrorSchema = z.union([
  z.object({ error: z.object({ message: z.string().min(1) }) }).transform((b) => b.error.message),
  z.object({ message: z.string().min(1) }).transform((body) => body.message),
]);

/**
 * What the gateway says went wrong. The `message` of an `HttpErrorResponse` is
 * Angular's own "Http failure response for <url>", which hides the reason.
 */
export function gatewayErrorMessage(error: Error | undefined): string | null {
  if (!error) return null;
  if (!(error instanceof HttpErrorResponse)) return error.message;
  return gatewayErrorSchema.safeParse(error.error).data ?? error.message;
}
