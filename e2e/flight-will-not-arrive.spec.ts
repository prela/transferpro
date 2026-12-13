import pg from 'pg'
import { instantFromWallClock } from '../shared/date'
import { operationalDay, pinOperationalClock, previousOperationalNoon } from './fixtures/operational-clock'
import { expect, test } from './fixtures/playwright'
import { recordTransfer } from './fixtures/record-transfer'
import { seedMember, seedTenant } from './fixtures/seed'
import { hydrated, signIn, signOut, switchLocale, switchTheme } from './fixtures/ui'

test.beforeEach(async ({ page }) => {
  await pinOperationalClock(page, previousOperationalNoon())
})

function required(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '')
    throw new Error(`${name} is required`)
  return value
}

async function createdId(response: { ok: () => boolean, status: () => number, text: () => Promise<string>, json: () => Promise<unknown> }): Promise<string> {
  if (!response.ok())
    throw new Error(`${response.status()} ${await response.text()}`)
  const body = await response.json() as { id: string }
  return body.id
}

const willNotArriveHr = 'Let ne dolazi u ovu zračnu luku'
const willNotArriveEn = 'Flight will not arrive here'
const notConfirmedHr = 'nije potvrđeno'
const notConfirmedEn = 'not confirmed'
// Years before the read, so "not confirmed" does not depend on the wall clock.
const staleArrival = '2020-01-15T11:00:00.000Z'

async function storeFacts(willNotArriveRideId: string, unconfirmedRideId: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: required('DATABASE_MIGRATE_URL'), max: 1 })
  try {
    await pool.query(
      `update app.transfers set flight_will_not_arrive = true
       where id = (select transfer_id from app.rides where id = $1)`,
      [willNotArriveRideId],
    )
    await pool.query(
      `update app.transfers set expected_arrival_at = $1, landing_at = null
       where id = (select transfer_id from app.rides where id = $2)`,
      [staleArrival, unconfirmedRideId],
    )
  }
  finally {
    await pool.end()
  }
}

test('the office and the Driver show a flight that will not arrive here, and an unconfirmed arrival', async ({ page }) => {
  test.setTimeout(120_000)
  const tenant = await seedTenant('flight-notice')
  const driver = await seedMember(tenant.tenantId, 'driver', 'Vozac')
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)

  const licence = '2031-01-01'
  const driverId = await createdId(await page.request.post('/api/drivers', {
    data: {
      name: 'Marko Let',
      kind: 'own',
      phone: '+385911110676',
      drivingLicenceExpiresOn: licence,
      transportLicenceExpiresOn: licence,
      memberUserId: driver.userId,
    },
  }))
  const vehicleId = await createdId(await page.request.post('/api/vehicles', {
    data: {
      registrationPlate: 'DU676AA',
      kind: 'fixed',
      seatCount: 4,
      registrationExpiresOn: licence,
      technicalInspectionExpiresOn: licence,
      insuranceExpiresOn: licence,
    },
  }))
  const clientId = await createdId(await page.request.post('/api/clients', {
    data: { name: 'Klijent Let', kind: 'agency' },
  }))
  const startLocationId = await createdId(await page.request.post('/api/locations', {
    data: { name: 'Zracna luka', kind: 'airport', iata: 'DBV' },
  }))
  const endLocationId = await createdId(await page.request.post('/api/locations', {
    data: { name: 'Hotel Let', kind: 'hotel' },
  }))
  const day = operationalDay(page)
  const missedGuest = 'Ana Let'
  const quietGuest = 'Iva Potvrda'
  async function record(guestName: string, wall: string, flightNumber: string) {
    const recorded = await recordTransfer(page.request, {
      data: {
        clientId,
        pickupAt: instantFromWallClock(`${day}T${wall}`, 'Europe/Zagreb').toISOString(),
        startLocationId,
        endLocationId,
        passengerCount: 1,
        guestName,
        flightNumber,
        price: 10,
        payment: 'cash',
        airportMark: true,
        luggageCount: 0,
        childSeatCount: 0,
        note: null,
        tabla: '',
      },
    })
    if (!recorded.ok())
      throw new Error(`${recorded.status()} ${await recorded.text()}`)
    return await recorded.json() as { transfer: { id: string }, ride: { id: string } }
  }
  const missed = await record(missedGuest, '12:00', 'OU 384')
  const quiet = await record(quietGuest, '18:00', 'OU 400')
  await storeFacts(missed.ride.id, quiet.ride.id)
  for (const rideId of [missed.ride.id, quiet.ride.id]) {
    const assigned = await page.request.post(`/api/rides/${rideId}/assign`, {
      data: { version: 0, driverId, vehicleId },
    })
    if (!assigned.ok())
      throw new Error(`${assigned.status()} ${await assigned.text()}`)
  }

  await page.goto('/')
  const homeRow = page.getByRole('region', { name: 'Pozornost' }).getByRole('listitem').filter({ hasText: missedGuest })
  await homeRow.getByRole('button').click()
  const detail = page.locator('#ride-detail')
  await expect(detail.locator('dd', { hasText: willNotArriveHr })).toBeVisible()

  await switchTheme(page, 'dark')
  await expect(detail.locator('dd', { hasText: willNotArriveHr })).toBeVisible()
  await page.goto('/transfers')
  await page.getByRole('button', { name: 'Proširi sve', exact: true }).click()
  const missedRow = page.getByRole('region', { name: `Detalji: ${missedGuest}` })
  const quietRow = page.getByRole('region', { name: `Detalji: ${quietGuest}` })
  await expect(missedRow.getByText(willNotArriveHr)).toBeVisible()
  await expect(quietRow.getByText(notConfirmedHr)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Upozorenja (1)', exact: true })).toBeVisible()
  // The guest name on the day row does not open the Ride. The address does.
  await page.goto(`/transfers?day=${day}&ride=${quiet.ride.id}`)
  await hydrated(page)
  await expect(detail.locator('dd', { hasText: notConfirmedHr })).toBeVisible()
  await expect(detail.locator('dd', { hasText: willNotArriveHr })).toHaveCount(0)

  await switchTheme(page, 'light')
  await expect(detail.locator('dd', { hasText: notConfirmedHr })).toBeVisible()
  await page.goto('/transfers')
  await page.getByRole('button', { name: 'Proširi sve', exact: true }).click()
  await expect(page.getByRole('region', { name: `Detalji: ${missedGuest}` }).getByText(willNotArriveHr)).toBeVisible()
  await expect(page.getByRole('region', { name: `Detalji: ${quietGuest}` }).getByText(notConfirmedHr)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Upozorenja (1)', exact: true })).toBeVisible()

  await switchLocale(page, 'en')
  await page.getByRole('button', { name: 'Expand all', exact: true }).click()
  await expect(page.getByRole('region', { name: `Details: ${missedGuest}` }).getByText(willNotArriveEn)).toBeVisible()
  await expect(page.getByRole('region', { name: `Details: ${quietGuest}` }).getByText(notConfirmedEn)).toBeVisible()
  await switchLocale(page, 'hr')

  await signOut(page)
  await signIn(page, driver.email, driver.password, tenant.name)
  // The next Ride is open. A later Ride stays a row until the Driver taps it.
  async function expectDriverNotices() {
    await expect(page.getByText(willNotArriveHr)).toBeVisible()
    const later = page.locator('article').filter({ hasText: quietGuest })
    await expect(later).toBeVisible()
    if (await later.getByRole('heading', { name: quietGuest, exact: true }).count() === 0)
      await later.getByRole('button', { expanded: false }).click()
    await expect(later.getByText(notConfirmedHr)).toBeVisible()
  }
  await expectDriverNotices()
  await switchTheme(page, 'dark')
  await expectDriverNotices()
  await switchTheme(page, 'light')
  await expectDriverNotices()

  await signOut(page)
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  const listed = await page.request.get(`/api/transfers?date=${day}`)
  if (!listed.ok())
    throw new Error(`${listed.status()} ${await listed.text()}`)
  const rides = (await listed.json() as { rides: Array<{
    guestName: string
    transferId: string
    version: number
    clientId: string
    pickupAt: string
    startLocationId: string
    endLocationId: string
    passengerCount: number
    price: string
    payment: string
    airportMark: boolean
    luggageCount: number
    childSeatCount: number
    note: string | null
    tabla: string
  }> }).rides
  const target = rides.find(row => row.guestName === missedGuest)
  if (target === undefined)
    throw new Error('missing ride')
  const changed = await page.request.patch(`/api/transfers/${target.transferId}`, {
    data: {
      clientId: target.clientId,
      pickupAt: target.pickupAt,
      startLocationId: target.startLocationId,
      endLocationId: target.endLocationId,
      passengerCount: target.passengerCount,
      guestName: target.guestName,
      flightNumber: 'OU 392',
      price: Number(target.price),
      payment: target.payment,
      airportMark: target.airportMark,
      luggageCount: target.luggageCount,
      childSeatCount: target.childSeatCount,
      note: target.note,
      tabla: target.tabla,
      version: target.version,
    },
  })
  if (!changed.ok())
    throw new Error(`${changed.status()} ${await changed.text()}`)

  await page.goto('/transfers')
  await hydrated(page)
  await page.getByRole('button', { name: 'Proširi sve', exact: true }).click()
  await expect(page.getByText(willNotArriveHr)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Upozorenja (0)', exact: true })).toBeVisible()
})
