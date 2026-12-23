import type { APIResponse, Page } from '@playwright/test'
import pg from 'pg'
import { addCalendarDays, calendarDateInTimeZone } from '../shared/date'
import { pastPickupOnThisOperationalDay } from '../shared/testing/past-pickup'
import { expectNoAxeViolations } from './fixtures/axe'
import { expect, test } from './fixtures/playwright'
import { recordTransfer } from './fixtures/record-transfer'
import { memberPassword, seedMember, seedTenant } from './fixtures/seed'
import { hydrated, openNewTransfer, signIn, signOut, switchLocale, switchTheme, useTheme } from './fixtures/ui'

/**
 * Office warning, driver banners, idle sign-out, and a revoked session
 * (ADR-0057). The warning tests use the real clock and an older sign-in,
 * so the banner and the server agree. The idle tests install the clock
 * at the real current time: a historical clock would make the sign-in
 * look as if it were in the future.
 */

const licence = addCalendarDays(calendarDateInTimeZone('Europe/Zagreb', new Date()), 400)

function required(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '')
    throw new Error(`${name} is required`)
  return value
}

async function createdId(response: APIResponse): Promise<string> {
  if (!response.ok())
    throw new Error(`${response.status()} ${await response.text()}`)
  const body = await response.json() as { id: string }
  return body.id
}

/** The trigger rewrites expires_at from created_at, so the row stays inside the cap. */
async function ageSignIn(email: string, interval: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: required('AUTH_DATABASE_URL'), max: 1 })
  try {
    const updated = await pool.query(
      `update auth.session set created_at = now() - $2::interval
       where user_id = (select id from auth."user" where lower(email) = lower($1))`,
      [email, interval],
    )
    if (updated.rowCount !== 1)
      throw new Error('Session age did not match one row.')
  }
  finally {
    await pool.end()
  }
}

async function storedDrafts(page: Page): Promise<string> {
  return page.evaluate(() => Object.entries(localStorage)
    .filter(([key]) => key.startsWith('transferpro-transfer-draft:'))
    .map(([, value]) => value)
    .join('\n'))
}

async function openTransfer(page: Page) {
  await hydrated(page)
  const dialog = page.getByRole('dialog')
  if (await dialog.isVisible())
    return dialog
  await openNewTransfer(page)
  await expect(dialog).toBeVisible()
  return dialog
}

async function assignHoldingRide(page: Page, driverUserId: string): Promise<string> {
  const driverId = await createdId(await page.request.post('/api/drivers', {
    data: {
      name: 'Vozač Sesija',
      kind: 'own',
      phone: '+385911110099',
      memberUserId: driverUserId,
      drivingLicenceExpiresOn: licence,
      transportLicenceExpiresOn: licence,
    },
  }))
  const vehicleId = await createdId(await page.request.post('/api/vehicles', {
    data: {
      registrationPlate: `ZG${crypto.randomUUID().replaceAll('-', '').slice(0, 6).toUpperCase()}`,
      kind: 'fixed',
      seatCount: 4,
      registrationExpiresOn: licence,
      technicalInspectionExpiresOn: licence,
      insuranceExpiresOn: licence,
    },
  }))
  const clientId = await createdId(await page.request.post('/api/clients', {
    data: { name: 'Klijent Sesija', kind: 'agency' },
  }))
  const startLocationId = await createdId(await page.request.post('/api/locations', {
    data: { name: 'Polazak Sesija', kind: 'airport' },
  }))
  const endLocationId = await createdId(await page.request.post('/api/locations', {
    data: { name: 'Dolazak Sesija', kind: 'hotel' },
  }))
  const recorded = await recordTransfer(page.request, {
    data: {
      clientId,
      pickupAt: pastPickupOnThisOperationalDay().toISOString(),
      startLocationId,
      endLocationId,
      passengerCount: 1,
      guestName: 'Gost Sesija',
      price: 42.5,
      payment: 'cash',
      airportMark: false,
      luggageCount: 0,
      childSeatCount: 0,
    },
  })
  expect(recorded.ok()).toBeTruthy()
  const body = await recorded.json() as { ride: { id: string } }
  const assigned = await page.request.post(`/api/rides/${body.ride.id}/assign`, {
    data: { version: 0, driverId, vehicleId },
  })
  expect(assigned.ok()).toBeTruthy()
  return body.ride.id
}

test.describe('@phone', () => {
  test('the office warning appears before the twelve-hour end and does not sign out', async ({ page }) => {
    const tenant = await seedTenant('session-office-warn')
    await useTheme(page, 'light')
    await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
    await ageSignIn(tenant.adminEmail, '11 hours 50 minutes')
    await page.reload()
    const warning = page.getByText('Sesija završava za oko 15 minuta.')
    await expect(warning).toBeVisible()
    await expect(page.getByRole('heading', { level: 1, name: 'Početna', exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expectNoAxeViolations(page)

    await switchTheme(page, 'dark')
    await expect(warning).toBeVisible()
    await expectNoAxeViolations(page)

    await switchLocale(page, 'en')
    await expect(page.getByText('This session ends in about 15 minutes.')).toBeVisible()
    await expect(page.getByRole('heading', { level: 1, name: 'Home', exact: true })).toBeVisible()
  })

  test('a driver sees the ending banner, and both banners while a ride holds', async ({ page }) => {
    test.setTimeout(120_000)
    const tenant = await seedTenant('session-driver-banner')
    const driver = await seedMember(tenant.tenantId, 'driver', 'session-driver')
    await useTheme(page, 'light')
    await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
    const rideId = await assignHoldingRide(page, driver.userId)
    await page.context().clearCookies()
    await signIn(page, driver.email, memberPassword, tenant.name)

    await ageSignIn(driver.email, '11 hours 40 minutes')
    await page.reload()
    const held = page.getByText('Vožnja u tijeku drži sesiju otvorenom.')
    await expect(held).toBeVisible()
    await expect(page.getByText('i za vrijeme vožnje')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: tenant.name, exact: true })).toBeVisible()
    await expectNoAxeViolations(page)

    await ageSignIn(driver.email, '15 hours 40 minutes')
    await page.reload()
    const cap = page.getByText('i za vrijeme vožnje')
    await expect(held).toBeVisible()
    await expect(cap).toBeVisible()
    await expectNoAxeViolations(page)
    await switchTheme(page, 'dark')
    await expect(held).toBeVisible()
    await expect(cap).toBeVisible()
    await expectNoAxeViolations(page)

    await switchLocale(page, 'en')
    await expect(page.getByText('A ride in progress is keeping this session open.')).toBeVisible()
    await expect(page.getByText('including during the ride')).toBeVisible()

    const done = await page.request.post(`/api/rides/${rideId}/done`, { data: {} })
    expect(done.ok()).toBeTruthy()
    await page.reload()
    await expect(page.getByLabel('Email').or(page.getByLabel('E-pošta'))).toBeVisible()
    await expect(page.getByText('including during the ride')).toHaveCount(0)
    await expect(page.getByText('i za vrijeme vožnje')).toHaveCount(0)
  })
})

test.describe('@phone', () => {
  test('a driver without a holding ride sees only the thirty-minute banner', async ({ page }) => {
    const tenant = await seedTenant('session-driver-plain')
    const driver = await seedMember(tenant.tenantId, 'driver', 'session-plain')
    await useTheme(page, 'light')
    await signIn(page, driver.email, memberPassword, tenant.name)
    await ageSignIn(driver.email, '11 hours 40 minutes')
    await page.reload()
    const ending = page.getByText('Sesija završava za oko 30 minuta.')
    await expect(ending).toBeVisible()
    await expect(page.getByText('Vožnja u tijeku drži sesiju otvorenom.')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: tenant.name, exact: true })).toBeVisible()
    await expectNoAxeViolations(page)
    await switchTheme(page, 'dark')
    await expect(ending).toBeVisible()
    await expectNoAxeViolations(page)
  })
})

test.describe('@phone', () => {
  test('idle sign-out keeps the draft, and a live refresh is not a person', async ({ page }) => {
    test.setTimeout(120_000)
    const tenant = await seedTenant('session-idle')
    await page.clock.install({ time: new Date() })
    await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
    const dialog = await openTransfer(page)
    await dialog.getByLabel('Ime gosta').fill('Ana Sesija')
    await expect.poll(() => storedDrafts(page)).toContain('Ana Sesija')

    // Ten refreshes fire in this jump. The last one must not start a new half hour.
    // Recording a transfer leaves Home, so the open form is the proof they are still in.
    await page.clock.fastForward(10 * 60 * 1000)
    await expect(dialog.getByLabel('Ime gosta')).toHaveValue('Ana Sesija')
    await expect(page.getByLabel('E-pošta')).toHaveCount(0)

    await page.evaluate(() => {
      sessionStorage.setItem('transferpro-transfer-filters:00000000-0000-4000-8000-0000000000aa:person', '{"search":"Ana Sesija"}')
    })
    await page.clock.fastForward(25 * 60 * 1000)
    await expect(page.getByLabel('E-pošta')).toBeVisible()
    await expect.poll(() => storedDrafts(page)).toContain('Ana Sesija')
    await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).some(key => key.startsWith('transferpro-transfer-filters:')))).toBe(false)
  })

  test('an action in one tab keeps the other tab signed in', async ({ browser }) => {
    test.setTimeout(120_000)
    const tenant = await seedTenant('session-idle-tabs')
    const context = await browser.newContext()
    const start = new Date()
    const pageA = await context.newPage()
    const pageB = await context.newPage()
    await pageA.clock.install({ time: start })
    await pageB.clock.install({ time: start })
    await useTheme(pageA, 'light')
    await useTheme(pageB, 'light')
    await signIn(pageA, tenant.adminEmail, tenant.password, tenant.name)
    await pageB.goto('/')
    await expect(pageB.getByRole('heading', { level: 1, name: 'Početna', exact: true })).toBeVisible()
    await hydrated(pageA)
    await hydrated(pageB)
    await expectNoAxeViolations(pageA)

    await switchTheme(pageA, 'dark')
    await switchTheme(pageB, 'dark')
    await expectNoAxeViolations(pageA)

    // One jump moves both pages: this context shares the fake clock.
    // Twenty minutes with no action is still inside the half hour.
    await pageB.clock.fastForward(20 * 60 * 1000)
    await expect(pageA.getByLabel('E-pošta')).toHaveCount(0)
    await expect(pageB.getByLabel('E-pošta')).toHaveCount(0)

    // A key in tab A only. Tab B does not act.
    const dialog = await openTransfer(pageA)
    await dialog.getByLabel('Ime gosta').fill('idle-draft')
    await expect.poll(() => storedDrafts(pageA)).toContain('idle-draft')

    // Forty minutes since the tabs opened, twenty since the key in A.
    await pageB.clock.fastForward(20 * 60 * 1000)
    await expect(pageA.getByLabel('E-pošta')).toHaveCount(0)
    await expect(pageB.getByLabel('E-pošta')).toHaveCount(0)
    await expect(dialog.getByLabel('Ime gosta')).toHaveValue('idle-draft')

    await pageB.clock.fastForward(15 * 60 * 1000)
    await expect(pageB.getByLabel('E-pošta')).toBeVisible({ timeout: 20_000 })
    await expect(pageA.getByLabel('E-pošta')).toBeVisible({ timeout: 20_000 })
    await expect.poll(() => storedDrafts(pageA)).toContain('idle-draft')
    await context.close()
  })
})

/**
 * Issue #745. The 60-second poll uses bare `$fetch('/api/session')`. If that
 * GET is still in flight when sign-out clears the shared shell, a late 200
 * writes the signed-in shell back and the tab stays on Home.
 *
 * Hold the poll after the server has already answered 200, sign out, then
 * deliver that stale body. The tab must stay on the sign-in form.
 */
test('a late session poll does not restore a cleared shell after sign-out', async ({ page }) => {
  test.setTimeout(120_000)
  const tenant = await seedTenant('session-poll-race')
  await page.clock.install({ time: new Date() })
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  await hydrated(page)

  // Start the GET while the cookie is still valid, then delay delivery.
  // Releasing after sign-out must not call the server again: that would 401
  // and hide the race. Chromium's memory cache also hides a repeat from
  // page.route, so the hold lives on window.fetch.
  await page.evaluate(() => {
    const original = window.fetch.bind(window)
    const pending: Array<() => void> = []
    const statuses: number[] = []
    let hold = false
    window.fetch = (input, init) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
      if (!hold || !url.includes('/api/session'))
        return original(input, init)
      const started = original(input, init).then((response) => {
        statuses.push(response.status)
        return response
      })
      // Deliver the 200 even if poll() later aborts. The write guard must
      // still refuse that body after the shell is already cleared.
      return new Promise((resolve, reject) => {
        pending.push(() => {
          started.then(resolve, reject)
        })
      })
    }
    Reflect.set(window, '__sessionPending', pending)
    Reflect.set(window, '__sessionHoldStatuses', statuses)
    Reflect.set(window, '__holdSession', () => {
      hold = true
    })
    Reflect.set(window, '__releaseSessionHold', () => {
      hold = false
    })
  })

  await page.evaluate(() => {
    const arm = Reflect.get(window, '__holdSession')
    if (typeof arm === 'function')
      arm()
  })
  await page.clock.fastForward(60_000)
  await expect.poll(() => page.evaluate(() => {
    const pending = Reflect.get(window, '__sessionPending')
    return Array.isArray(pending) ? pending.length : 0
  })).toBeGreaterThan(0)
  // Sign out only after the held GET has already answered 200. A 401 here
  // would leave the tab signed out without covering the stale-shell write.
  await expect.poll(() => page.evaluate(() => {
    const statuses = Reflect.get(window, '__sessionHoldStatuses')
    return Array.isArray(statuses) ? statuses : []
  })).toContain(200)

  // Let later session reads through so sign-out can paint the form. The
  // held poll stays in the pending list until it is released below.
  await page.evaluate(() => {
    const releaseHold = Reflect.get(window, '__releaseSessionHold')
    if (typeof releaseHold === 'function')
      releaseHold()
  })
  await signOut(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Početna', exact: true })).toHaveCount(0)
  await expect.poll(() => page.evaluate(async () => (await fetch('/api/session')).status)).toBe(401)

  await page.evaluate(() => {
    const pending = Reflect.get(window, '__sessionPending')
    if (!Array.isArray(pending))
      return
    while (pending.length > 0) {
      const release = pending.shift()
      if (typeof release === 'function')
        release()
    }
  })
  // The fake clock owns timers. Give Vue a turn to apply a late shell write.
  await page.clock.runFor(500)

  await expect(page.getByLabel('E-pošta')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: 'Početna', exact: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Transferpro' })).toBeVisible()
  // Cookie gone and the signed-in shell stayed cleared: a live read is 401,
  // and Home does not come back from the stale poll body.
  await expect.poll(() => page.evaluate(async () => (await fetch('/api/session')).status)).toBe(401)
})

test('a click in a hidden tab does not keep the office session', async ({ page }) => {
  test.setTimeout(120_000)
  const tenant = await seedTenant('session-hidden')
  await page.clock.install({ time: new Date() })
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  await hydrated(page)
  await page.clock.fastForward(20 * 60 * 1000)
  await expect(page.getByRole('heading', { level: 1, name: 'Početna', exact: true })).toBeVisible()

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  })
  await page.keyboard.press('a')
  await page.mouse.click(20, 20)
  await page.clock.fastForward(10 * 60 * 1000 + 5_000)
  await expect(page.getByLabel('E-pošta')).toBeVisible()
})

test.describe('@phone', () => {
  test('a password change on another device keeps the transfer draft', async ({ browser }) => {
    const tenant = await seedTenant('session-revoke')
    const first = await browser.newContext()
    const page = await first.newPage()
    await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
    const dialog = await openTransfer(page)
    await dialog.getByLabel('Ime gosta').fill('Ana Ostaje')
    await expect.poll(() => storedDrafts(page)).toContain('Ana Ostaje')

    const second = await browser.newContext()
    const other = await second.newPage()
    await signIn(other, tenant.adminEmail, tenant.password, tenant.name)
    await other.goto('/profile')
    await hydrated(other)
    const next = 'e2e-changed-session1'
    await other.getByLabel('Trenutna lozinka', { exact: true }).fill(tenant.password)
    await other.getByLabel('Nova lozinka', { exact: true }).fill(next)
    await other.getByLabel('Potvrda lozinke', { exact: true }).fill(next)
    await other.getByRole('button', { name: 'Spremi lozinku', exact: true }).click()
    await expect(other.getByText('Lozinka je promijenjena', { exact: true })).toBeVisible()

    await page.reload()
    await expect(page.getByLabel('E-pošta')).toBeVisible()
    await expect.poll(() => storedDrafts(page)).toContain('Ana Ostaje')
    await first.close()
    await second.close()
  })
})
