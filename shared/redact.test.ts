import { expect, it } from 'vitest'
import { redact, REDACTED } from './redact'
import { scrubSentryPayload } from './sentry'

const token = 'current-tool-token-9911'

it('drops an invoicing token from a log line, a job payload, and an error-tracker event', () => {
  const logged = redact({
    msg: 'invoicing settings saved',
    token,
    invoicingToken: token,
    job: { name: 'invoice-create', data: { token, invoiceId: '9e4b3f6d-5555-4555-8555-555555555555' } },
  })
  expect(logged).toMatchObject({
    token: REDACTED,
    invoicingToken: REDACTED,
    job: { data: { token: REDACTED } },
  })
  expect(JSON.stringify(logged)).not.toContain(token)

  const event = scrubSentryPayload({
    type: undefined,
    event_id: '00000000000000000000000000000000',
    platform: 'node',
    timestamp: 1,
    extra: { token, lineText: 'Transfer' },
  })
  expect(JSON.stringify(event)).not.toContain(token)
})

it('redacts an allowlist, a dsn, a passphrase, and the flight-status page address in an error-tracker event', () => {
  const allowlist = 'owner@example.com'
  const dsn = 'https://o0.ingest.sentry.io/0'
  const passphrase = 'backup-passphrase-value'
  const page = 'https://board.example/arrivals'
  const event = scrubSentryPayload({
    type: undefined,
    event_id: '00000000000000000000000000000000',
    platform: 'node',
    timestamp: 1,
    extra: {
      MAIL_ALLOWLIST: allowlist,
      dsn,
      PASSPHRASE: passphrase,
      FLIGHT_STATUS_PAGE_URL: page,
      SENTRY_RELEASE: 'abc123',
    },
  })
  const text = JSON.stringify(event)
  expect(text).not.toContain(allowlist)
  expect(text).not.toContain(dsn)
  expect(text).not.toContain(passphrase)
  expect(text).not.toContain(page)
  expect(text).toContain('abc123')
})
