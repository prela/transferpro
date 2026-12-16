import { Buffer } from 'node:buffer'
import { expect, it } from 'vitest'
import { parseAppEnv } from './index'

/**
 * Env seam: `parseAppEnv` is what boot reads. The log level is part of that
 * result, not a separate `process.env` lookup at log time.
 * Production cases that are not about the auth scheme use https. An http
 * URL is refused when NODE_ENV is production and DEPLOY_ENV is not preview.
 * Fixture only: those assertions are unchanged.
 */
const base = {
  DATABASE_URL: 'postgres://app@127.0.0.1:5432/transferpro',
  AUTH_DATABASE_URL: 'postgres://auth@127.0.0.1:5432/transferpro',
  QUEUE_DATABASE_URL: 'postgres://queue@127.0.0.1:5432/transferpro',
  PLATFORM_DATABASE_URL: 'postgres://platform@127.0.0.1:5432/transferpro',
  BETTER_AUTH_SECRET: 'transferpro-test-secret-32-characters',
  BETTER_AUTH_URL: 'http://localhost:3000',
  RESEND_API_KEY: 'test-resend-key',
}

/**
 * Documentation ranges only (RFC 5737 and RFC 3849). Not a deployment.
 * Existing production cases keep their own assertions; this list is what
 * lets them reach those assertions once production requires the variable.
 */
const trustedProxyFixture = '192.0.2.10, 192.0.2.0/24, 2001:db8::/32'

it('defaults the log level to info in production and debug locally', () => {
  expect(parseAppEnv({ ...base, NODE_ENV: 'production', TRUSTED_PROXIES: trustedProxyFixture, MAILER: 'resend', BETTER_AUTH_URL: 'https://localhost:3000' }).LOG_LEVEL).toBe('info')
  expect(parseAppEnv({ ...base, NODE_ENV: 'development' }).LOG_LEVEL).toBe('debug')
  expect(parseAppEnv({ ...base, LOG_LEVEL: '' }).LOG_LEVEL).toBe('debug')
})

it('uses an explicit log level from the environment', () => {
  expect(parseAppEnv({ ...base, NODE_ENV: 'production', TRUSTED_PROXIES: trustedProxyFixture, MAILER: 'resend', BETTER_AUTH_URL: 'https://localhost:3000', LOG_LEVEL: 'warn' }).LOG_LEVEL).toBe('warn')
})

it('rejects an unknown log level', () => {
  expect(() => parseAppEnv({ ...base, LOG_LEVEL: 'verbose' })).toThrow()
})

it('allows a missing RESEND_API_KEY outside production', () => {
  const { RESEND_API_KEY: _removed, ...withoutKey } = base
  expect(parseAppEnv({ ...withoutKey, NODE_ENV: 'test' }).RESEND_API_KEY).toBeUndefined()
  expect(parseAppEnv({ ...base, NODE_ENV: 'test' }).RESEND_API_KEY).toBe('test-resend-key')
  expect(() => parseAppEnv({ ...withoutKey, NODE_ENV: 'production', TRUSTED_PROXIES: trustedProxyFixture, MAILER: 'resend', BETTER_AUTH_URL: 'https://localhost:3000' })).toThrow()
  expect(parseAppEnv(withoutKey).RESEND_API_KEY).toBeUndefined()
})

it('requires MAILER=resend and the Resend key in production', () => {
  const { RESEND_API_KEY: _removed, ...withoutKey } = base
  expect(() => parseAppEnv({ ...base, NODE_ENV: 'production', TRUSTED_PROXIES: trustedProxyFixture })).toThrow()
  expect(() => parseAppEnv({ ...withoutKey, NODE_ENV: 'production', TRUSTED_PROXIES: trustedProxyFixture, MAILER: 'resend', BETTER_AUTH_URL: 'https://localhost:3000' })).toThrow()
  expect(() => parseAppEnv({ ...base, NODE_ENV: 'production', TRUSTED_PROXIES: trustedProxyFixture, MAILER: 'console' })).toThrow()
  expect(parseAppEnv({ ...base, NODE_ENV: 'production', TRUSTED_PROXIES: trustedProxyFixture, MAILER: 'resend', BETTER_AUTH_URL: 'https://localhost:3000' })).toMatchObject({
    MAILER: 'resend',
    RESEND_API_KEY: 'test-resend-key',
  })
})

/**
 * Preview runs the production image and must not spend the shared Resend
 * quota. The opt-in is exact: `1`, together with `MAILER=console`.
 * Anything else keeps the production rule (ADR-0013, ADR-0037).
 */
it('allows MAILER=console in production only when ALLOW_CONSOLE_MAILER is 1', () => {
  const { RESEND_API_KEY: _removed, ...withoutKey } = base
  expect(parseAppEnv({
    ...withoutKey,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'console',
    ALLOW_CONSOLE_MAILER: '1',
    BETTER_AUTH_URL: 'https://localhost:3000',
  })).toMatchObject({
    MAILER: 'console',
    RESEND_API_KEY: undefined,
  })
  expect(parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    ALLOW_CONSOLE_MAILER: '1',
    BETTER_AUTH_URL: 'https://localhost:3000',
  })).toMatchObject({
    MAILER: 'resend',
    RESEND_API_KEY: 'test-resend-key',
  })
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'console',
    ALLOW_CONSOLE_MAILER: '0',
  })).toThrow()
  expect(() => parseAppEnv({
    ...withoutKey,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    ALLOW_CONSOLE_MAILER: '1',
  })).toThrow()
  expect(() => parseAppEnv({
    ...withoutKey,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    ALLOW_CONSOLE_MAILER: '1',
    BETTER_AUTH_URL: 'https://localhost:3000',
  })).toThrow()
})

it('accepts an optional SENTRY_DSN and SENTRY_RELEASE', () => {
  expect(parseAppEnv(base).SENTRY_DSN).toBeUndefined()
  expect(parseAppEnv(base).SENTRY_RELEASE).toBeUndefined()
  expect(parseAppEnv({
    ...base,
    SENTRY_DSN: 'https://o0.ingest.sentry.io/0',
    SENTRY_RELEASE: 'abc123def456',
  })).toMatchObject({
    SENTRY_DSN: 'https://o0.ingest.sentry.io/0',
    SENTRY_RELEASE: 'abc123def456',
  })
  expect(() => parseAppEnv({ ...base, SENTRY_DSN: 'not-a-url' })).toThrow()
})

it('requires the platform role url', () => {
  const { PLATFORM_DATABASE_URL: _removed, ...withoutPlatform } = base
  expect(() => parseAppEnv(withoutPlatform)).toThrow()
})

it('leaves MAILER unset in development and test', () => {
  expect(parseAppEnv(base).MAILER).toBeUndefined()
  expect(parseAppEnv({ ...base, NODE_ENV: 'test' }).MAILER).toBeUndefined()
  expect(parseAppEnv({ ...base, NODE_ENV: 'development', MAILER: 'console' }).MAILER).toBe('console')
  expect(parseAppEnv({ ...base, NODE_ENV: 'development', MAILER: 'resend' }).MAILER).toBe('resend')
})

/**
 * Preview names the only addresses that may reach Resend. Unset and blank
 * leave the selection alone. A blank entry or a bad email fails boot, and
 * the message does not repeat the value (ADR-0042).
 */
it('parses MAIL_ALLOWLIST as trimmed, case-insensitive emails', () => {
  expect(parseAppEnv(base).MAIL_ALLOWLIST).toBeUndefined()
  expect(parseAppEnv({ ...base, MAIL_ALLOWLIST: '' }).MAIL_ALLOWLIST).toBeUndefined()
  expect(parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    BETTER_AUTH_URL: 'https://localhost:3000',
    MAIL_ALLOWLIST: ' Owner@Example.COM , second@example.com ',
  }).MAIL_ALLOWLIST).toEqual(['owner@example.com', 'second@example.com'])
  const listed = 'owner@example.com'
  const invalid = 'not-an-email'
  expect(() => parseAppEnv({ ...base, MAIL_ALLOWLIST: `${listed},` })).toThrow('MAIL_ALLOWLIST has a blank or invalid email.')
  expect(() => parseAppEnv({ ...base, MAIL_ALLOWLIST: invalid })).toThrow('MAIL_ALLOWLIST has a blank or invalid email.')
  expect(() => parseAppEnv({ ...base, MAIL_ALLOWLIST: '   ' })).toThrow('MAIL_ALLOWLIST has a blank or invalid email.')
  expect(() => parseAppEnv({ ...base, MAIL_ALLOWLIST: `${listed}, ${invalid}` })).toThrow('MAIL_ALLOWLIST has a blank or invalid email.')
  try {
    parseAppEnv({ ...base, MAIL_ALLOWLIST: `${listed}, ${invalid}` })
  }
  catch (error) {
    const text = String(error)
    expect(text).not.toContain(listed)
    expect(text).not.toContain(invalid)
  }
})

/**
 * Preview and production both run with NODE_ENV=production. DEPLOY_ENV is
 * how boot tells them apart. Preview cannot start without MAIL_ALLOWLIST.
 * Unset, blank, and production leave the list optional, including the
 * ADR-0037 console opt-in. A typo fails boot and the message omits the value.
 */
it('boots preview when MAIL_ALLOWLIST is set', () => {
  expect(parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    DEPLOY_ENV: 'preview',
    MAIL_ALLOWLIST: 'owner@example.com',
  })).toMatchObject({
    DEPLOY_ENV: 'preview',
    MAILER: 'resend',
    MAIL_ALLOWLIST: ['owner@example.com'],
  })
  // Preview still uses the production image, so the resend rule stays.
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    DEPLOY_ENV: 'preview',
    MAIL_ALLOWLIST: 'owner@example.com',
  })).toThrow('Invalid input: expected \\"resend\\"')
})

it('fails preview boot when MAIL_ALLOWLIST is unset', () => {
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    DEPLOY_ENV: 'preview',
  })).toThrow('MAIL_ALLOWLIST is required when DEPLOY_ENV is preview.')
})

it('fails preview boot when MAIL_ALLOWLIST is blank', () => {
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    DEPLOY_ENV: 'preview',
    MAIL_ALLOWLIST: '',
  })).toThrow('MAIL_ALLOWLIST is required when DEPLOY_ENV is preview.')
})

it('leaves MAIL_ALLOWLIST optional when DEPLOY_ENV is unset, blank, or production', () => {
  expect(parseAppEnv(base).DEPLOY_ENV).toBeUndefined()
  expect(parseAppEnv(base).MAIL_ALLOWLIST).toBeUndefined()
  expect(parseAppEnv({ ...base, DEPLOY_ENV: '' }).DEPLOY_ENV).toBeUndefined()
  expect(parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    BETTER_AUTH_URL: 'https://localhost:3000',
  }).MAIL_ALLOWLIST).toBeUndefined()
  expect(parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    BETTER_AUTH_URL: 'https://localhost:3000',
    DEPLOY_ENV: 'production',
  })).toMatchObject({
    DEPLOY_ENV: 'production',
    MAIL_ALLOWLIST: undefined,
  })

  const { RESEND_API_KEY: _removed, ...withoutKey } = base
  expect(parseAppEnv({
    ...withoutKey,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'console',
    ALLOW_CONSOLE_MAILER: '1',
    DEPLOY_ENV: 'production',
    BETTER_AUTH_URL: 'https://localhost:3000',
  })).toMatchObject({
    DEPLOY_ENV: 'production',
    MAILER: 'console',
    MAIL_ALLOWLIST: undefined,
  })
})

it('rejects an unknown DEPLOY_ENV without echoing the value', () => {
  const unexpected = 'staging-not-a-deploy-env'
  expect(() => parseAppEnv({ ...base, DEPLOY_ENV: unexpected })).toThrow(
    'DEPLOY_ENV must be preview, production, or unset.',
  )
  try {
    parseAppEnv({ ...base, DEPLOY_ENV: unexpected })
  }
  catch (error) {
    expect(String(error)).not.toContain(unexpected)
  }
})

it('defaults MAPS to none and refuses google without a key', () => {
  expect(parseAppEnv(base).MAPS).toBe('none')
  expect(parseAppEnv(base).MAPS_API_KEY).toBeUndefined()
  expect(parseAppEnv({ ...base, NODE_ENV: 'production', TRUSTED_PROXIES: trustedProxyFixture, MAILER: 'resend', BETTER_AUTH_URL: 'https://localhost:3000' }).MAPS).toBe('none')
  expect(parseAppEnv({ ...base, MAPS: 'none', MAPS_API_KEY: '' }).MAPS_API_KEY).toBeUndefined()
  expect(() => parseAppEnv({ ...base, MAPS: 'google' })).toThrow()
  expect(() => parseAppEnv({ ...base, MAPS: 'google', MAPS_API_KEY: '' })).toThrow()
  expect(() => parseAppEnv({ ...base, MAPS: 'osm' })).toThrow()
  expect(parseAppEnv({ ...base, MAPS: 'google', MAPS_API_KEY: 'maps-live-key' })).toMatchObject({
    MAPS: 'google',
    MAPS_API_KEY: 'maps-live-key',
  })
  try {
    parseAppEnv({ ...base, MAPS: 'google' })
  }
  catch (error) {
    expect(String(error)).not.toContain('maps-live-key')
  }
})

it('keeps MAPS_EMBED_KEY optional, treats blank as missing, and never echoes the key', () => {
  const embedKey = 'embed-secret-value'
  expect(parseAppEnv(base).MAPS_EMBED_KEY).toBeUndefined()
  expect(parseAppEnv({ ...base, MAPS: 'none', MAPS_EMBED_KEY: '' }).MAPS_EMBED_KEY).toBeUndefined()
  expect(parseAppEnv({ ...base, MAPS: 'none', MAPS_EMBED_KEY: embedKey })).toMatchObject({
    MAPS: 'none',
    MAPS_EMBED_KEY: embedKey,
  })
  expect(parseAppEnv({
    ...base,
    MAPS: 'google',
    MAPS_API_KEY: 'maps-live-key',
    MAPS_EMBED_KEY: '',
  }).MAPS_EMBED_KEY).toBeUndefined()
  expect(parseAppEnv({
    ...base,
    MAPS: 'google',
    MAPS_API_KEY: 'maps-live-key',
    MAPS_EMBED_KEY: embedKey,
  })).toMatchObject({
    MAPS: 'google',
    MAPS_API_KEY: 'maps-live-key',
    MAPS_EMBED_KEY: embedKey,
  })
  try {
    parseAppEnv({ ...base, MAPS: 'google', MAPS_EMBED_KEY: embedKey })
  }
  catch (error) {
    expect(String(error)).not.toContain(embedKey)
  }
  try {
    parseAppEnv({ ...base, MAPS: 'osm', MAPS_EMBED_KEY: embedKey })
  }
  catch (error) {
    expect(String(error)).not.toContain(embedKey)
  }
})

it('defaults FLIGHT_STATUS to none and refuses an unknown value without echoing it', () => {
  expect(parseAppEnv(base).FLIGHT_STATUS).toBe('none')
  expect(parseAppEnv(base).FLIGHT_STATUS_AIRPORT).toBeUndefined()
  expect(parseAppEnv(base).FLIGHT_STATUS_PAGE_URL).toBeUndefined()
  expect(parseAppEnv({ ...base, FLIGHT_STATUS: '' }).FLIGHT_STATUS).toBe('none')
  expect(parseAppEnv({ ...base, FLIGHT_STATUS: 'none' }).FLIGHT_STATUS).toBe('none')
  expect(parseAppEnv({ ...base, NODE_ENV: 'production', TRUSTED_PROXIES: trustedProxyFixture, MAILER: 'resend', BETTER_AUTH_URL: 'https://localhost:3000' }).FLIGHT_STATUS).toBe('none')
  const unexpected = 'vendor-name'
  const airport = 'XMP'
  const page = 'https://board.example/arrivals'
  expect(() => parseAppEnv({ ...base, FLIGHT_STATUS: unexpected })).toThrow('FLIGHT_STATUS must be none or arrivals-page.')
  expect(() => parseAppEnv({ ...base, FLIGHT_STATUS: 'nope' })).toThrow('FLIGHT_STATUS must be none or arrivals-page.')
  try {
    parseAppEnv({ ...base, FLIGHT_STATUS: unexpected })
  }
  catch (error) {
    expect(String(error)).not.toContain(unexpected)
    expect(String(error)).toContain('FLIGHT_STATUS must be none or arrivals-page.')
  }
  expect(() => parseAppEnv({ ...base, FLIGHT_STATUS: 'arrivals-page' })).toThrow('FLIGHT_STATUS_AIRPORT is required.')
  expect(() => parseAppEnv({
    ...base,
    FLIGHT_STATUS: 'arrivals-page',
    FLIGHT_STATUS_AIRPORT: airport,
  })).toThrow('FLIGHT_STATUS_PAGE_URL is required.')
  expect(() => parseAppEnv({
    ...base,
    FLIGHT_STATUS: 'arrivals-page',
    FLIGHT_STATUS_PAGE_URL: page,
  })).toThrow('FLIGHT_STATUS_AIRPORT is required.')
  try {
    parseAppEnv({
      ...base,
      FLIGHT_STATUS: 'arrivals-page',
      FLIGHT_STATUS_AIRPORT: 'not-a-code',
      FLIGHT_STATUS_PAGE_URL: page,
    })
  }
  catch (error) {
    expect(String(error)).toContain('FLIGHT_STATUS_AIRPORT is invalid.')
    expect(String(error)).not.toContain('not-a-code')
    expect(String(error)).not.toContain(page)
  }
  const secretUrl = 'https://user:secret-token@board.example/arrivals'
  try {
    parseAppEnv({
      ...base,
      FLIGHT_STATUS: 'arrivals-page',
      FLIGHT_STATUS_AIRPORT: airport,
      FLIGHT_STATUS_PAGE_URL: secretUrl,
    })
  }
  catch (error) {
    expect(String(error)).toContain('FLIGHT_STATUS_PAGE_URL is invalid.')
    expect(String(error)).not.toContain('secret-token')
    expect(String(error)).not.toContain('board.example')
  }
  expect(parseAppEnv({
    ...base,
    FLIGHT_STATUS: 'arrivals-page',
    FLIGHT_STATUS_AIRPORT: 'xmp',
    FLIGHT_STATUS_PAGE_URL: page,
  })).toMatchObject({
    FLIGHT_STATUS: 'arrivals-page',
    FLIGHT_STATUS_AIRPORT: 'XMP',
    FLIGHT_STATUS_PAGE_URL: page,
  })
})

const invoicingKey = Buffer.alloc(32, 4).toString('base64')

it('defaults INVOICING to none and does not require the key', () => {
  expect(parseAppEnv(base).INVOICING).toBe('none')
  expect(parseAppEnv(base).INVOICING_SECRET_KEY).toBeUndefined()
  expect(parseAppEnv({ ...base, INVOICING: '' }).INVOICING).toBe('none')
  expect(parseAppEnv({ ...base, INVOICING: 'none', INVOICING_SECRET_KEY: invoicingKey }).INVOICING_SECRET_KEY).toHaveLength(32)
})

it('refuses an invoicing adapter without the key and does not echo a bad value', () => {
  expect(() => parseAppEnv({ ...base, INVOICING: 'current' })).toThrow(/INVOICING_SECRET_KEY is required/)
  const bad = 'not-a-real-key'
  expect(() => parseAppEnv({ ...base, INVOICING: 'current', INVOICING_SECRET_KEY: bad })).toThrow(/INVOICING_SECRET_KEY is invalid/)
  try {
    parseAppEnv({ ...base, INVOICING: 'current', INVOICING_SECRET_KEY: bad })
  }
  catch (error) {
    expect(String(error)).not.toContain(bad)
  }
  try {
    parseAppEnv({ ...base, INVOICING: 'nope' })
  }
  catch (error) {
    expect(String(error)).not.toContain('nope')
    expect(String(error)).toMatch(/INVOICING must be none, fake, current, or unset/)
  }
  expect(parseAppEnv({ ...base, INVOICING: 'current', INVOICING_SECRET_KEY: invoicingKey })).toMatchObject({
    INVOICING: 'current',
  })
})

/**
 * Preview runs the production image, so `NODE_ENV=production` covers both.
 * Outside production the list is optional. ADR-0072.
 */
it('requires TRUSTED_PROXIES in production and leaves it optional otherwise', () => {
  expect(parseAppEnv(base).TRUSTED_PROXIES).toEqual([])
  expect(parseAppEnv({ ...base, NODE_ENV: 'development' }).TRUSTED_PROXIES).toEqual([])
  expect(parseAppEnv({ ...base, NODE_ENV: 'test' }).TRUSTED_PROXIES).toEqual([])
  expect(parseAppEnv({ ...base, TRUSTED_PROXIES: '' }).TRUSTED_PROXIES).toEqual([])
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    MAILER: 'resend',
  })).toThrow('TRUSTED_PROXIES is required when NODE_ENV is production.')
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    MAILER: 'resend',
    TRUSTED_PROXIES: '',
  })).toThrow('TRUSTED_PROXIES is required when NODE_ENV is production.')
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    MAILER: 'console',
    ALLOW_CONSOLE_MAILER: '1',
  })).toThrow('TRUSTED_PROXIES is required when NODE_ENV is production.')
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    MAILER: 'resend',
    DEPLOY_ENV: 'preview',
    MAIL_ALLOWLIST: 'owner@example.com',
  })).toThrow('TRUSTED_PROXIES is required when NODE_ENV is production.')
})

/**
 * A valid list is addresses and CIDR ranges, trimmed. An invalid entry
 * fails boot in every environment, and neither the bad entry nor a
 * neighbouring valid entry is copied into the message. ADR-0072.
 */
it('parses TRUSTED_PROXIES and does not echo an invalid entry', () => {
  expect(parseAppEnv({
    ...base,
    TRUSTED_PROXIES: ` ${trustedProxyFixture} `,
  }).TRUSTED_PROXIES).toEqual(['192.0.2.10', '192.0.2.0/24', '2001:db8::/32'])
  expect(parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    MAILER: 'resend',
    TRUSTED_PROXIES: trustedProxyFixture,
    BETTER_AUTH_URL: 'https://localhost:3000',
  }).TRUSTED_PROXIES).toEqual(['192.0.2.10', '192.0.2.0/24', '2001:db8::/32'])
  const invalid = 'not-a-proxy'
  const listed = '192.0.2.10'
  expect(() => parseAppEnv({ ...base, TRUSTED_PROXIES: `${listed}, ${invalid}` })).toThrow(
    'TRUSTED_PROXIES has a blank or invalid entry.',
  )
  expect(() => parseAppEnv({ ...base, TRUSTED_PROXIES: `${listed},` })).toThrow(
    'TRUSTED_PROXIES has a blank or invalid entry.',
  )
  expect(() => parseAppEnv({ ...base, TRUSTED_PROXIES: '   ' })).toThrow(
    'TRUSTED_PROXIES has a blank or invalid entry.',
  )
  try {
    parseAppEnv({ ...base, TRUSTED_PROXIES: `${listed}, ${invalid}` })
  }
  catch (error) {
    const text = String(error)
    expect(text).not.toContain(listed)
    expect(text).not.toContain(invalid)
  }
})

/**
 * Production may leave DEPLOY_ENV unset. That still counts as production:
 * a fake invoicing adapter and an http auth URL are refused. Preview keeps
 * both for the rehearsal. A refusal names the rule and not the URL. ADR-0043.
 */
it('refuses a fake invoicing adapter and an http auth URL on production', () => {
  const https = 'https://localhost:3000'
  const http = 'http://localhost:3000'
  const fake = {
    INVOICING: 'fake',
    INVOICING_SECRET_KEY: invoicingKey,
  }
  const production = {
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    BETTER_AUTH_URL: https,
  }
  expect(() => parseAppEnv({ ...base, ...production, ...fake })).toThrow(
    'INVOICING must not be fake when NODE_ENV is production.',
  )
  expect(() => parseAppEnv({
    ...base,
    ...production,
    ...fake,
    DEPLOY_ENV: 'production',
  })).toThrow('INVOICING must not be fake when NODE_ENV is production.')
  expect(() => parseAppEnv({
    ...base,
    ...production,
    ...fake,
    DEPLOY_ENV: '',
  })).toThrow('INVOICING must not be fake when NODE_ENV is production.')

  expect(() => parseAppEnv({
    ...base,
    ...production,
    BETTER_AUTH_URL: http,
  })).toThrow('BETTER_AUTH_URL must use https when NODE_ENV is production.')
  expect(() => parseAppEnv({
    ...base,
    ...production,
    DEPLOY_ENV: 'production',
    BETTER_AUTH_URL: http,
  })).toThrow('BETTER_AUTH_URL must use https when NODE_ENV is production.')
  try {
    parseAppEnv({
      ...base,
      ...production,
      BETTER_AUTH_URL: http,
    })
  }
  catch (error) {
    expect(String(error)).not.toContain(http)
  }

  expect(parseAppEnv({
    ...base,
    ...production,
    DEPLOY_ENV: 'preview',
    MAIL_ALLOWLIST: 'owner@example.com',
    BETTER_AUTH_URL: http,
    ...fake,
  })).toMatchObject({
    DEPLOY_ENV: 'preview',
    INVOICING: 'fake',
    BETTER_AUTH_URL: http,
  })
  expect(parseAppEnv({
    ...base,
    ...fake,
    BETTER_AUTH_URL: http,
  })).toMatchObject({
    INVOICING: 'fake',
    BETTER_AUTH_URL: http,
  })
  expect(parseAppEnv({ ...base, ...production }).BETTER_AUTH_URL).toBe(https)
  expect(parseAppEnv({
    ...base,
    ...production,
    DEPLOY_ENV: 'production',
  }).DEPLOY_ENV).toBe('production')
})

/**
 * The migrator URL is not app configuration. Boot refuses it in every
 * environment, including preview and an unset deploy env. Blank is unset.
 * The message does not include the URL. ADR-0043.
 */
it('refuses a migrate URL in the app env in every environment', () => {
  const migrateUrl = 'postgres://owner@127.0.0.1:5432/transferpro'
  const message = 'DATABASE_MIGRATE_URL must not be set.'
  const https = 'https://localhost:3000'
  expect(() => parseAppEnv({ ...base, DATABASE_MIGRATE_URL: migrateUrl })).toThrow(message)
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'development',
    DATABASE_MIGRATE_URL: migrateUrl,
  })).toThrow(message)
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'test',
    DATABASE_MIGRATE_URL: migrateUrl,
  })).toThrow(message)
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    BETTER_AUTH_URL: https,
    DATABASE_MIGRATE_URL: migrateUrl,
  })).toThrow(message)
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    DEPLOY_ENV: 'production',
    BETTER_AUTH_URL: https,
    DATABASE_MIGRATE_URL: migrateUrl,
  })).toThrow(message)
  expect(() => parseAppEnv({
    ...base,
    NODE_ENV: 'production',
    TRUSTED_PROXIES: trustedProxyFixture,
    MAILER: 'resend',
    DEPLOY_ENV: 'preview',
    MAIL_ALLOWLIST: 'owner@example.com',
    DATABASE_MIGRATE_URL: migrateUrl,
  })).toThrow(message)
  expect(() => parseAppEnv({ ...base, DATABASE_MIGRATE_URL: '   ' })).toThrow(message)
  expect(parseAppEnv({ ...base, DATABASE_MIGRATE_URL: '' }).DATABASE_URL).toBe(base.DATABASE_URL)
  try {
    parseAppEnv({ ...base, DATABASE_MIGRATE_URL: migrateUrl })
  }
  catch (error) {
    expect(String(error)).not.toContain(migrateUrl)
    expect(String(error)).not.toContain('127.0.0.1')
  }
})
