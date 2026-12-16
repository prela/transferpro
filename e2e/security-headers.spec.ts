import type { Page } from '@playwright/test'
import { instantFromWallClock, operationalDateInTimeZone } from '../shared/date'
import { expect, test } from './fixtures/playwright'
import { recordTransfer } from './fixtures/record-transfer'
import { seedMember, seedTenant } from './fixtures/seed'
import { hydrated, signIn } from './fixtures/ui'

/**
 * Baseline headers on the built server (ADR-0072).
 * Playwright starts that server with NODE_ENV=test, which is one of the
 * two environments that send the headers. Dev sends none.
 */

const ONE_YEAR = 'max-age=31536000'

function expectSecurityHeaders(headers: Record<string, string>): void {
  expect(headers['strict-transport-security']).toBe(ONE_YEAR)
  expect(headers['x-content-type-options']).toBe('nosniff')
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
  const permissions = headers['permissions-policy'] ?? ''
  expect(permissions).toContain('camera=()')
  expect(permissions).toContain('microphone=()')
  expect(permissions).toContain('geolocation=()')
  const policy = headers['content-security-policy'] ?? ''
  expect(policy).toContain('default-src \'self\'')
  expect(policy).toContain('script-src \'self\' \'unsafe-inline\'')
  expect(policy).toContain('style-src \'self\' \'unsafe-inline\'')
  expect(policy).toContain('img-src \'self\' data:')
  expect(policy).toContain('frame-src about:')
  expect(policy).toContain('frame-ancestors \'none\'')
  expect(policy).toContain('object-src \'none\'')
  expect(policy).toContain('base-uri \'self\'')
  expect(policy).toContain('form-action \'self\'')
  expect(policy).toContain('worker-src \'self\'')
  expect(policy).not.toContain('nonce-')
  expect(policy).not.toContain('unsafe-eval')
  expect(headers['content-security-policy-report-only']).toBeUndefined()
  const dsn = process.env.SENTRY_DSN?.trim()
  if (dsn === undefined || dsn === '')
    expect(policy).toContain('connect-src \'self\';')
  else
    expect(policy).toContain(`connect-src 'self' ${new URL(dsn).origin}`)
}

test('the built server sends the security headers on a page and on an API response', async ({ page }) => {
  const loaded = await page.goto('/')
  expect(loaded).not.toBeNull()
  expectSecurityHeaders(loaded!.headers())
  const api = await page.request.get('/api/session')
  expectSecurityHeaders(api.headers())
})

/**
 * Violations the browser reports. The built-in console text is included
 * because a blocked load can be logged before the page listener attaches.
 */
function watchCsp(page: Page): string[] {
  const violations: string[] = []
  page.on('console', (message) => {
    const text = message.text()
    if (text.startsWith('csp-violation') || text.includes('Content Security Policy'))
      violations.push(text)
  })
  return violations
}

async function armCsp(page: Page): Promise<string[]> {
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      console.error(`csp-violation ${event.effectiveDirective} ${event.blockedURI} ${event.sourceFile}:${event.lineNumber}`)
    })
  })
  return watchCsp(page)
}

/** The worker registers after hydration. A block shows up as a violation, not a hang. */
async function settleWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    if (!('serviceWorker' in navigator))
      return
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise(resolve => setTimeout(resolve, 3000)),
    ])
  })
}

test('Home, Transfers, an open map, and the Driver list report no CSP violation', async ({ page }) => {
  test.setTimeout(120_000)
  const violations = await armCsp(page)
  const tenant = await seedTenant('csp')
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  await hydrated(page)
  await settleWorker(page)
  expect(violations).toEqual([])

  await page.goto('/transfers')
  await hydrated(page)
  expect(violations).toEqual([])

  const client = await page.request.post('/api/clients', { data: { name: 'Klijent', kind: 'agency' } })
  expect(client.ok()).toBe(true)
  const clientId = (await client.json() as { id: string }).id
  const start = await page.request.post('/api/locations', {
    data: {
      name: 'Polazak',
      kind: 'other',
      // A place reference without an address is refused. The text is not a place.
      address: 'Ulica 1',
      place: { provider: 'google', placeRef: 'ChIJcspStart' },
    },
  })
  expect(start.ok()).toBe(true)
  const startLocationId = (await start.json() as { id: string }).id
  const end = await page.request.post('/api/locations', {
    data: {
      name: 'Dolazak',
      kind: 'other',
      address: 'Ulica 2',
      place: { provider: 'google', placeRef: 'ChIJcspEnd' },
    },
  })
  expect(end.ok()).toBe(true)
  const endLocationId = (await end.json() as { id: string }).id
  const day = operationalDateInTimeZone('Europe/Zagreb', new Date())
  const recorded = await recordTransfer(page.request, {
    data: {
      clientId,
      startLocationId,
      endLocationId,
      passengerCount: 1,
      price: 0,
      payment: 'cash',
      airportMark: false,
      luggageCount: 0,
      childSeatCount: 0,
      guestName: 'CSP1',
      pickupAt: instantFromWallClock(`${day}T10:00`, 'Europe/Zagreb').toISOString(),
    },
  })
  expect(recorded.ok()).toBe(true)

  await page.goto(`/transfers?day=${day}`)
  await hydrated(page)
  await page.getByRole('row', { name: /Prikaži detalje: CSP1/ }).click()
  const detail = page.locator('#ride-detail')
  const showMap = detail.getByRole('button', { name: 'Prikaži na karti', exact: true }).first()
  await showMap.click()
  await expect(detail.locator('iframe')).toBeVisible()
  expect(violations).toEqual([])

  // The day list refreshes on its own, so the profile menu click never settles.
  // Dropping the cookie is the sign-out the next account needs.
  await page.context().clearCookies()
  const driver = await seedMember(tenant.tenantId, 'driver', 'Vozac')
  await signIn(page, driver.email, driver.password, tenant.name)
  await hydrated(page)
  await expect(page.getByRole('heading', { level: 1, name: tenant.name })).toBeVisible()
  expect(violations).toEqual([])
})
