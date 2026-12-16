import { z } from 'zod'

/**
 * Zod compiles a parser with `Function()` unless this is set first.
 * That call is reported as a CSP violation even when it throws, and the
 * baseline policy has no `'unsafe-eval'` (ADR-0072). The flag has to be
 * set before the first parse: the probe result is cached.
 */
export function disableZodEval(): void {
  z.config({ jitless: true })
}
