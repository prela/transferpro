import { expect, it } from 'vitest'
import { MAPS_EMBED_FRAME_ORIGIN } from '../modules/locations'
import { responseSecurityHeaders } from './security-headers'

/**
 * The baseline from ADR-0072, copied as a literal. The frame source and the
 * error-tracker origin are the only parts that vary. A helper that rebuilt
 * this string the way the code does would pass by construction.
 */
const BASELINE = 'default-src \'self\'; script-src \'self\' \'unsafe-inline\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data:; connect-src \'self\'; frame-src https://embed.example; frame-ancestors \'none\'; object-src \'none\'; base-uri \'self\'; form-action \'self\'; worker-src \'self\''

const embedOrigin = 'https://embed.example'

it('sends the baseline on production and on test, and nothing while developing', () => {
  expect(responseSecurityHeaders({
    nodeEnv: 'development',
    sentryDsn: undefined,
    embedOrigin,
  })).toBeNull()
  // A configured tracker must not turn the policy on under nuxi dev.
  expect(responseSecurityHeaders({
    nodeEnv: 'development',
    sentryDsn: 'https://public@tracker.example/1',
    embedOrigin,
  })).toBeNull()
  expect(responseSecurityHeaders({
    nodeEnv: undefined,
    sentryDsn: undefined,
    embedOrigin,
  })).toBeNull()

  const production = responseSecurityHeaders({
    nodeEnv: 'production',
    sentryDsn: undefined,
    embedOrigin,
  })
  expect(production).toEqual({
    'Strict-Transport-Security': 'max-age=31536000',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': BASELINE,
  })

  const test = responseSecurityHeaders({
    nodeEnv: 'test',
    sentryDsn: undefined,
    embedOrigin,
  })
  // The test map is about:blank, so the frame source is that scheme.
  // The production origin would block the fake map (ADR-0052, ADR-0072).
  expect(test?.['Content-Security-Policy']).toBe(BASELINE.replace('https://embed.example', 'about:'))
  expect(test?.['Strict-Transport-Security']).toBe('max-age=31536000')
  expect(test?.['Content-Security-Policy']).not.toContain('nonce-')
  expect(test?.['Content-Security-Policy']).not.toContain('includeSubDomains')
  expect(test?.['Strict-Transport-Security']).not.toContain('includeSubDomains')
  expect(test?.['Strict-Transport-Security']).not.toContain('preload')
})

it('names only the maps embed origin when the server is not the test fake', () => {
  const headers = responseSecurityHeaders({
    nodeEnv: 'production',
    sentryDsn: undefined,
    embedOrigin: MAPS_EMBED_FRAME_ORIGIN,
  })
  const policy = headers?.['Content-Security-Policy'] ?? ''
  expect(policy).toContain(`frame-src ${MAPS_EMBED_FRAME_ORIGIN};`)
  expect(policy).not.toContain('about:')
})

it('adds the error tracker origin, and not the key or the path, when a DSN is set', () => {
  const headers = responseSecurityHeaders({
    nodeEnv: 'production',
    sentryDsn: 'https://public@tracker.example/1',
    embedOrigin,
  })
  const policy = headers?.['Content-Security-Policy'] ?? ''
  expect(policy).toContain('connect-src \'self\' https://tracker.example;')
  expect(policy).not.toContain('public')
  expect(policy).not.toContain('/1')
  expect(headers?.['Content-Security-Policy-Report-Only']).toBeUndefined()
})

it('ignores a DSN that is not an http(s) URL', () => {
  const headers = responseSecurityHeaders({
    nodeEnv: 'production',
    sentryDsn: 'not-a-url',
    embedOrigin,
  })
  expect(headers?.['Content-Security-Policy']).toBe(BASELINE)
})
