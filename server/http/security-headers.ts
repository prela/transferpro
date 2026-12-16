/**
 * Response headers for the built server (ADR-0072).
 * `nuxi dev` runs with `NODE_ENV=development` and sends none of these, so
 * hot reload is not blocked by the baseline policy. Production and test
 * both send them. Nitro inlines `process.env.NODE_ENV` in a production
 * build, so callers pass {@link nodeEnv} from core, which reads the live value.
 */

/** 365 days. The header omits `includeSubDomains` and `preload` (ADR-0072). */
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365

export interface SecurityHeaderInput {
  /** Live `NODE_ENV`. Development and anything else send no security headers. */
  readonly nodeEnv: string | undefined
  /** Set when the error tracker is configured. The key must not reach the policy. */
  readonly sentryDsn: string | undefined
  /** Origin of the map embed iframe. Test replaces this with `about:` (ADR-0052). */
  readonly embedOrigin: string
}

/**
 * The five headers, or null when this process is not production or test.
 * `'unsafe-inline'` stays: the server render writes inline scripts, and a
 * nonce-based policy is post-v1 (ADR-0072).
 */
export function responseSecurityHeaders(input: SecurityHeaderInput): Readonly<Record<string, string>> | null {
  if (input.nodeEnv !== 'production' && input.nodeEnv !== 'test')
    return null
  // The fake map navigates an iframe to about:blank. The production origin
  // would be a violation on every e2e map, and `about:` is not a production source.
  const frameSrc = input.nodeEnv === 'test' ? 'about:' : input.embedOrigin
  const tracker = trackerOrigin(input.sentryDsn)
  const connect = tracker === undefined ? '\'self\'' : `'self' ${tracker}`
  const policy = [
    'default-src \'self\'',
    'script-src \'self\' \'unsafe-inline\'',
    'style-src \'self\' \'unsafe-inline\'',
    'img-src \'self\' data:',
    `connect-src ${connect}`,
    `frame-src ${frameSrc}`,
    'frame-ancestors \'none\'',
    'object-src \'none\'',
    'base-uri \'self\'',
    'form-action \'self\'',
    'worker-src \'self\'',
  ].join('; ')
  return {
    'Strict-Transport-Security': `max-age=${ONE_YEAR_SECONDS}`,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    // An empty allowlist turns the feature off. The app uses none of them.
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': policy,
  }
}

/**
 * Origin of an http(s) DSN, without the key or the project path.
 * Anything else is ignored so a bad value cannot throw on a response.
 */
function trackerOrigin(dsn: string | undefined): string | undefined {
  if (dsn === undefined)
    return undefined
  const trimmed = dsn.trim()
  if (trimmed === '')
    return undefined
  let url: URL
  try {
    url = new URL(trimmed)
  }
  catch {
    return undefined
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return undefined
  return url.origin
}
