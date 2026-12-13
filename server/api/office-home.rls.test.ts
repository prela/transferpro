import type { TenantRole } from '../../shared'
import { loadEnvFile } from 'node:process'
import { hashPassword } from 'better-auth/crypto'
import { createApp, toWebHandler } from 'h3'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { addCalendarDays, calendarDateInTimeZone, instantFromWallClock, officeHomeSchema, transferDaySchema } from '../../shared'
import { createClient } from '../modules/clients'
import { createDriver, updateDriver } from '../modules/drivers'
import { createLocation } from '../modules/locations'
import { createPartner } from '../modules/partners'
import { closeTenantRuntime, createTenant, handleAuthRequest } from '../modules/tenancy'
import { assignRide, createTransfer, declineRide, handOffRide, readOfficeHome, recordPartnerConfirmation } from '../modules/transfers'
import { createVehicle } from '../modules/vehicles'
import getOfficeHome from './office-home.get'
import getTransfers from './transfers.get'

/**
 * GET /api/office-home. The role cases use a real sign-in. The snapshot
 * clock is noon on the Tenant's calendar date, so the operational day does
 * not depend on the minute the test starts. Pickups stay inside the window.
 */
loadEnvFile('.env')
loadEnvFile('.env.migrate')

function required(name: string): string {
  const value = process.env[name]
  if (!value)
    throw new Error(`${name} is required`)
  return value
}

const authDatabaseUrl = required('AUTH_DATABASE_URL')
const migrateDatabaseUrl = required('DATABASE_MIGRATE_URL')
const password = 'office-home-http-password'
const zone = 'Europe/Zagreb'
const authPool = new pg.Pool({ connectionString: authDatabaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateDatabaseUrl })
const authUrl = required('BETTER_AUTH_URL')

const app = createApp()
app.use('/api/office-home', getOfficeHome)
app.use('/api/transfers', getTransfers)
const callHome = toWebHandler(app)

beforeAll(async () => {
  const owner = await ownerPool.connect()
  const auth = await authPool.connect()
  try {
    await owner.query('begin')
    await owner.query(`delete from app.mail_outbox where tenant_id::text in (
      select id from auth.organization where slug like 'ohm-%'
    )`)
    await owner.query(`delete from app.ride_alert where tenant_id::text in (
      select id from auth.organization where slug like 'ohm-%'
    )`)
    await owner.query(`delete from app.rides where tenant_id::text in (
      select id from auth.organization where slug like 'ohm-%'
    )`)
    await owner.query(`delete from app.transfers where tenant_id::text in (
      select id from auth.organization where slug like 'ohm-%'
    )`)
    await owner.query(`delete from app.drivers where tenant_id::text in (
      select id from auth.organization where slug like 'ohm-%'
    )`)
    await owner.query(`delete from app.vehicles where tenant_id::text in (
      select id from auth.organization where slug like 'ohm-%'
    )`)
    await owner.query(`delete from app.locations where tenant_id::text in (
      select id from auth.organization where slug like 'ohm-%'
    )`)
    await owner.query(`delete from app.clients where tenant_id::text in (
      select id from auth.organization where slug like 'ohm-%'
    )`)
    await owner.query(`delete from app.tenant_settings where tenant_id::text in (
      select id from auth.organization where slug like 'ohm-%'
    )`)
    await owner.query('commit')
    await auth.query('begin')
    await auth.query(`delete from auth.session where user_id in (select id from auth."user" where email like 'ohm-%@example.test')`)
    await auth.query(`delete from auth.member where user_id in (select id from auth."user" where email like 'ohm-%@example.test')`)
    await auth.query(`delete from auth."user" where email like 'ohm-%@example.test'`)
    await auth.query(`delete from auth.organization where slug like 'ohm-%'`)
    await auth.query('commit')
  }
  catch (error) {
    await owner.query('rollback')
    await auth.query('rollback')
    throw error
  }
  finally {
    owner.release()
    auth.release()
  }
})

afterAll(async () => {
  await closeTenantRuntime()
  await authPool.end()
  await ownerPool.end()
})

async function tenant(slug: string, adminName: string) {
  return createTenant({
    name: `Tenant ${slug}`,
    slug,
    adminEmail: `${slug}-admin@example.test`,
    adminName,
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
}

async function addMember(tenantId: string, email: string, name: string, role: TenantRole): Promise<string> {
  const userId = crypto.randomUUID()
  await authPool.query(
    `insert into auth."user" (id, name, email, email_verified, created_at, updated_at)
     values ($1, $2, $3, true, now(), now())`,
    [userId, name, email],
  )
  await authPool.query(
    `insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at)
     values ($1, $2, 'credential', $2, $3, now(), now())`,
    [crypto.randomUUID(), userId, await hashPassword(password)],
  )
  await authPool.query(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     values ($1, $2, $3, $4, now())`,
    [crypto.randomUUID(), tenantId, userId, role],
  )
  return userId
}

async function signIn(email: string): Promise<Headers> {
  const response = await handleAuthRequest(new Request(new URL('/api/auth/sign-in/email', authUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  }))
  if (!response.ok)
    throw new Error(`sign-in status ${response.status}`)
  return new Headers({ cookie: response.headers.getSetCookie().map(part => part.split(';')[0]).join('; ') })
}

function call(session?: Headers) {
  return callHome(new Request('http://localhost/api/office-home', {
    method: 'GET',
    headers: session,
  }))
}

async function auditCount(tenantId: string): Promise<number> {
  const result = await ownerPool.query<{ count: string }>(
    `select count(*) from app.audit_entry where tenant_id = $1`,
    [tenantId],
  )
  return Number(result.rows[0]?.count)
}

async function setRideState(rideId: string, state: 'done' | 'no-show' | 'cancelled') {
  await ownerPool.query(`update app.rides set state = $2 where id = $1`, [rideId, state])
}

it('no session is 401 and a driver is 403, and the refusal does not name a guest', async () => {
  const created = await tenant('ohm-driver', 'Hana Admin')
  await addMember(created.tenantId, 'ohm-driver-driver@example.test', 'Drago Driver', 'driver')
  const driver = await signIn('ohm-driver-driver@example.test')
  const guest = 'Tajna Gošća'

  const unsigned = await call()
  expect(unsigned.status).toBe(401)
  expect(await unsigned.text()).not.toContain(guest)

  const refused = await call(driver)
  expect(refused.status).toBe(403)
  expect(await refused.text()).not.toContain(guest)
  await expect(readOfficeHome(driver)).rejects.toMatchObject({ statusCode: 403 })
})

it('returns one snapshot for an admin and a dispatcher, hides another Tenant, and writes no audit entry', async () => {
  const created = await tenant('ohm-snap', 'Hana Admin')
  await addMember(created.tenantId, 'ohm-snap-dispatcher@example.test', 'Dino Dispatcher', 'dispatcher')
  await addMember(created.tenantId, 'ohm-snap-driver@example.test', 'Drago Driver', 'driver')
  const admin = await signIn('ohm-snap-admin@example.test')
  const dispatcher = await signIn('ohm-snap-dispatcher@example.test')
  await tenant('ohm-other', 'Iva Admin')
  const outsider = await signIn('ohm-other-admin@example.test')

  const calendar = calendarDateInTimeZone(zone, new Date())
  const previous = addCalendarDays(calendar, -1)
  const next = addCalendarDays(calendar, 1)
  const now = instantFromWallClock(`${calendar}T12:00`, zone)
  const client = await createClient(admin, { name: 'Agencija Mora', kind: 'agency' })
  const start = await createLocation(admin, { name: 'Zračna luka Izmišljena', kind: 'airport' })
  const end = await createLocation(admin, { name: 'Hotel Excelsior', kind: 'hotel' })
  const mustDriver = await createDriver(admin, {
    name: 'Marko Vozač',
    kind: 'own',
    phone: '+385911110201',
    drivingLicenceExpiresOn: '2030-01-01',
    transportLicenceExpiresOn: '2030-06-01',
  })
  await updateDriver(admin, mustDriver.id, { mustAccept: true })
  const plainDriver = await createDriver(admin, {
    name: 'Ana Slobodna',
    kind: 'own',
    phone: '+385911110202',
    drivingLicenceExpiresOn: '2030-01-01',
    transportLicenceExpiresOn: '2030-06-01',
  })
  const vehicle = await createVehicle(admin, {
    registrationPlate: 'DU200AA',
    kind: 'fixed',
    seatCount: 4,
    registrationExpiresOn: '2030-01-01',
    technicalInspectionExpiresOn: '2030-01-01',
    insuranceExpiresOn: '2030-01-01',
  })

  async function record(
    guestName: string,
    wall: string,
    payment: 'cash' | 'card' | 'invoice_to_agency',
    price: number,
    flightNumber?: string,
  ) {
    const recorded = await createTransfer(admin, {
      externalId: crypto.randomUUID(),
      clientId: client.id,
      pickupAt: instantFromWallClock(wall, zone).toISOString(),
      startLocationId: start.id,
      endLocationId: end.id,
      passengerCount: 2,
      guestName,
      flightNumber,
      price,
      payment,
      airportMark: false,
      luggageCount: 1,
      childSeatCount: 0,
    })
    return recorded.ride.id
  }

  await record('Alarm Ana', `${calendar}T14:00`, 'cash', 42.5, 'OU 384')
  await record('Agency Bill', `${calendar}T15:00`, 'invoice_to_agency', 0)
  await record('Far Ivo', `${calendar}T18:00`, 'card', 18)
  await record('Tomorrow Eva', `${next}T12:00`, 'cash', 10)
  await record('Yesterday Luka', `${previous}T12:00`, 'cash', 10)

  const waitingToday = await record('Waiting Nika', `${calendar}T13:00`, 'cash', 10)
  await assignRide(admin, { rideId: waitingToday, driverId: mustDriver.id, vehicleId: vehicle.id, version: 0 })
  const waitingTomorrow = await record('Waiting Tomorrow', `${next}T15:00`, 'cash', 10)
  await assignRide(admin, { rideId: waitingTomorrow, driverId: mustDriver.id, vehicleId: vehicle.id, version: 0 })

  const progressYesterday = await record('Progress Lara', `${previous}T11:00`, 'cash', 10)
  await assignRide(admin, { rideId: progressYesterday, driverId: plainDriver.id, vehicleId: vehicle.id, version: 0 })
  const progressToday = await record('Progress Today', `${calendar}T10:00`, 'cash', 10)
  await assignRide(admin, { rideId: progressToday, driverId: plainDriver.id, vehicleId: vehicle.id, version: 0 })

  const aheadId = await record('Ahead Only', `${calendar}T20:00`, 'cash', 10)
  await assignRide(admin, { rideId: aheadId, driverId: plainDriver.id, vehicleId: vehicle.id, version: 0 })

  await setRideState(await record('Done Mia', `${calendar}T11:00`, 'cash', 10), 'done')
  await setRideState(await record('No-show Mia', `${calendar}T09:00`, 'cash', 10), 'no-show')
  await setRideState(await record('Cancelled Tea', `${calendar}T08:00`, 'cash', 10), 'cancelled')

  const audits = await auditCount(created.tenantId)
  const snapshot = officeHomeSchema.parse(await readOfficeHome(admin, now))
  expect(officeHomeSchema.parse(await readOfficeHome(dispatcher, now))).toEqual(snapshot)
  expect(await auditCount(created.tenantId)).toBe(audits)

  expect(snapshot.unassigned.map(row => row.guestName)).toEqual([
    'Yesterday Luka',
    'Alarm Ana',
    'Agency Bill',
    'Far Ivo',
    'Tomorrow Eva',
  ])
  expect(Object.fromEntries(snapshot.unassigned.map(row => [row.guestName, row.unassignedAlarm]))).toEqual({
    'Yesterday Luka': false,
    'Alarm Ana': true,
    'Agency Bill': true,
    'Far Ivo': false,
    'Tomorrow Eva': false,
  })
  expect(snapshot.unassigned.find(row => row.guestName === 'Alarm Ana')).toMatchObject({
    price: '42.50',
    payment: 'cash',
    flightNumber: 'OU 384',
    start: 'Zračna luka Izmišljena',
    end: 'Hotel Excelsior',
    driverName: null,
    vehiclePlate: null,
  })
  expect(snapshot.unassigned.find(row => row.guestName === 'Far Ivo')).toMatchObject({
    price: '18.00',
    payment: 'card',
    flightNumber: null,
  })
  expect(snapshot.unassigned.find(row => row.guestName === 'Agency Bill')).toMatchObject({
    price: '0.00',
    payment: 'invoice_to_agency',
    flightNumber: null,
  })

  expect(snapshot.waitingOnAcceptance.map(row => row.guestName)).toEqual(['Waiting Nika', 'Waiting Tomorrow'])
  expect(snapshot.waitingOnAcceptance.every(row => !('unassignedAlarm' in row))).toBe(true)
  expect(snapshot.waitingOnAcceptance[0]).toMatchObject({
    driverName: 'Marko Vozač',
    vehiclePlate: 'DU200AA',
    state: 'assigned',
  })

  expect(snapshot.inProgress.map(row => row.guestName)).toEqual(['Progress Lara', 'Progress Today'])
  expect(Object.fromEntries(snapshot.inProgress.map(row => [row.guestName, row.unclosedMark]))).toEqual({
    'Progress Lara': true,
    'Progress Today': true,
  })
  expect(snapshot.inProgress.every(row => !('unassignedAlarm' in row))).toBe(true)
  expect(snapshot.waitingOnAcceptance.every(row => !('unclosedMark' in row))).toBe(true)
  expect(snapshot.inProgress[0]).toMatchObject({
    driverName: 'Ana Slobodna',
    vehiclePlate: 'DU200AA',
  })

  expect(snapshot.counts).toEqual({
    rides: 9,
    unassigned: 3,
    waitingOnAcceptance: 1,
    assignedNotStarted: 1,
    inProgress: 1,
    handedOff: 0,
    done: 1,
    noShow: 1,
    cancelled: 1,
  })
  expect(
    snapshot.counts.unassigned
    + snapshot.counts.waitingOnAcceptance
    + snapshot.counts.assignedNotStarted
    + snapshot.counts.inProgress
    + snapshot.counts.handedOff
    + snapshot.counts.done
    + snapshot.counts.noShow
    + snapshot.counts.cancelled,
  ).toBe(snapshot.counts.rides)
  const listed = [
    ...snapshot.unassigned,
    ...snapshot.waitingOnAcceptance,
    ...snapshot.inProgress,
  ].map(row => row.rideId)
  expect(new Set(listed).size).toBe(listed.length)
  expect(listed).not.toContain(aheadId)

  expect(await readOfficeHome(outsider, now)).toEqual({
    unassigned: [],
    waitingOnAcceptance: [],
    inProgress: [],
    handedOff: [],
    awaitingPartnerConfirmation: [],
    operationalDate: calendar,
    operationalDayStartHour: 5,
    counts: {
      rides: 0,
      unassigned: 0,
      waitingOnAcceptance: 0,
      assignedNotStarted: 0,
      inProgress: 0,
      handedOff: 0,
      done: 0,
      noShow: 0,
      cancelled: 0,
    },
    failedMails: [],
    invoiceWarnings: [],
    paymentReportingReminder: false,
  })

  const http = await call(admin)
  expect(http.status).toBe(200)
  officeHomeSchema.parse(await http.json())
})

it('counts the stored hour, and a pickup before that hour stays on the unassigned list', async () => {
  const created = await tenant('ohm-hour', 'Hana Admin')
  const admin = await signIn('ohm-hour-admin@example.test')
  await ownerPool.query(
    'update app.tenant_settings set operational_day_start_hour = 6 where tenant_id = $1',
    [created.tenantId],
  )
  // Noon on today's Zagreb date. A fixed calendar date ages out of the pickup window.
  const calendar = calendarDateInTimeZone(zone, new Date())
  const now = instantFromWallClock(`${calendar}T12:00`, zone)
  const client = await createClient(admin, { name: 'Agencija Mora', kind: 'agency' })
  const start = await createLocation(admin, { name: 'Zračna luka Izmišljena', kind: 'airport' })
  const end = await createLocation(admin, { name: 'Hotel Excelsior', kind: 'hotel' })

  async function record(guestName: string, wall: string) {
    const recorded = await createTransfer(admin, {
      externalId: crypto.randomUUID(),
      clientId: client.id,
      pickupAt: instantFromWallClock(wall, zone).toISOString(),
      startLocationId: start.id,
      endLocationId: end.id,
      passengerCount: 1,
      guestName,
      price: 10,
      payment: 'cash',
      airportMark: false,
      luggageCount: 0,
      childSeatCount: 0,
    })
    return recorded.ride.id
  }

  await record('Before six', `${calendar}T05:30`)
  await setRideState(await record('At six', `${calendar}T06:00`), 'done')
  await setRideState(await record('Next morning', `${addCalendarDays(calendar, 1)}T05:30`), 'done')

  const snapshot = officeHomeSchema.parse(await readOfficeHome(admin, now))
  expect(snapshot.unassigned.map(row => row.guestName)).toEqual(['Before six'])
  expect(snapshot.counts).toMatchObject({
    rides: 2,
    unassigned: 0,
    done: 2,
  })
})

it('turns the unclosed mark on from the stored landing plus the Tenant transfer duration', async () => {
  const created = await tenant('ohm-land', 'Hana Admin')
  await addMember(created.tenantId, 'ohm-land-dispatcher@example.test', 'Dino Dispatcher', 'dispatcher')
  const admin = await signIn('ohm-land-admin@example.test')
  const dispatcher = await signIn('ohm-land-dispatcher@example.test')
  const calendar = calendarDateInTimeZone(zone, new Date())
  const now = instantFromWallClock(`${calendar}T12:00`, zone)
  const client = await createClient(admin, { name: 'Agencija Mora', kind: 'agency' })
  const start = await createLocation(admin, { name: 'Zračna luka Izmišljena', kind: 'airport' })
  const end = await createLocation(admin, { name: 'Hotel Excelsior', kind: 'hotel' })
  const driver = await createDriver(admin, {
    name: 'Ana Slobodna',
    kind: 'own',
    phone: '+385911110183',
    drivingLicenceExpiresOn: '2030-01-01',
    transportLicenceExpiresOn: '2030-06-01',
  })
  const vehicle = await createVehicle(admin, {
    registrationPlate: 'DU183AA',
    kind: 'fixed',
    seatCount: 4,
    registrationExpiresOn: '2030-01-01',
    technicalInspectionExpiresOn: '2030-01-01',
    insuranceExpiresOn: '2030-01-01',
  })
  const recorded = await createTransfer(admin, {
    externalId: crypto.randomUUID(),
    clientId: client.id,
    pickupAt: instantFromWallClock(`${calendar}T10:30`, zone).toISOString(),
    startLocationId: start.id,
    endLocationId: end.id,
    passengerCount: 1,
    guestName: 'Landed Lana',
    price: 10,
    payment: 'cash',
    airportMark: true,
    luggageCount: 0,
    childSeatCount: 0,
  })
  await assignRide(admin, { rideId: recorded.ride.id, driverId: driver.id, vehicleId: vehicle.id, version: 0 })
  // 150 minutes before noon. Duration 60 marks: landing plus 120 is 30 minutes ago.
  // Duration 120 does not: landing plus 180 is 30 minutes ahead.
  const landing = new Date(now.getTime() - 150 * 60 * 1000)
  await ownerPool.query(
    `update app.transfers set landing_at = $1 where id = $2`,
    [landing.toISOString(), recorded.transfer.id],
  )

  const audits = await auditCount(created.tenantId)
  const marked = officeHomeSchema.parse(await readOfficeHome(admin, now))
  expect(officeHomeSchema.parse(await readOfficeHome(dispatcher, now))).toEqual(marked)
  expect(marked.inProgress.map(row => row.guestName)).toEqual(['Landed Lana'])
  expect(marked.inProgress[0]).toMatchObject({ unclosedMark: true })
  expect(await auditCount(created.tenantId)).toBe(audits)

  await ownerPool.query(
    'update app.tenant_settings set transfer_duration_minutes = 120 where tenant_id = $1',
    [created.tenantId],
  )
  const longer = officeHomeSchema.parse(await readOfficeHome(admin, now))
  expect(longer.inProgress[0]).toMatchObject({ unclosedMark: false })
  expect(await auditCount(created.tenantId)).toBe(audits)
})

it('carries a decline alert and the Driver name for any day, drops it when the Ride is assigned again, and hides the other Tenant', async () => {
  const created = await tenant('ohm-decline', 'Hana Admin')
  await addMember(created.tenantId, 'ohm-decline-dispatcher@example.test', 'Dino Dispatcher', 'dispatcher')
  const driverUserId = await addMember(created.tenantId, 'ohm-decline-driver@example.test', 'Marko Odbio', 'driver')
  const admin = await signIn('ohm-decline-admin@example.test')
  const dispatcher = await signIn('ohm-decline-dispatcher@example.test')
  const driverSession = await signIn('ohm-decline-driver@example.test')
  const calendar = calendarDateInTimeZone(zone, new Date())
  const tomorrow = addCalendarDays(calendar, 1)
  const later = addCalendarDays(calendar, 3)
  const now = instantFromWallClock(`${calendar}T12:00`, zone)
  const client = await createClient(admin, { name: 'Agencija Mora', kind: 'agency' })
  const start = await createLocation(admin, { name: 'Zračna luka Izmišljena', kind: 'airport' })
  const end = await createLocation(admin, { name: 'Hotel Excelsior', kind: 'hotel' })
  const driver = await createDriver(admin, {
    name: 'Marko Odbio',
    kind: 'own',
    phone: '+385911112481',
    drivingLicenceExpiresOn: '2030-01-01',
    transportLicenceExpiresOn: '2030-06-01',
    memberUserId: driverUserId,
  })
  const vehicle = await createVehicle(admin, {
    registrationPlate: 'DU248AA',
    kind: 'fixed',
    seatCount: 4,
    registrationExpiresOn: '2030-01-01',
    technicalInspectionExpiresOn: '2030-01-01',
    insuranceExpiresOn: '2030-01-01',
  })

  async function declinedRide(guestName: string, wall: string) {
    const recorded = await createTransfer(admin, {
      externalId: crypto.randomUUID(),
      clientId: client.id,
      pickupAt: instantFromWallClock(wall, zone).toISOString(),
      startLocationId: start.id,
      endLocationId: end.id,
      passengerCount: 1,
      guestName,
      price: 10,
      payment: 'cash',
      airportMark: false,
      luggageCount: 0,
      childSeatCount: 0,
    })
    await assignRide(admin, { rideId: recorded.ride.id, driverId: driver.id, vehicleId: vehicle.id, version: 0 })
    const declined = await declineRide(driverSession, recorded.ride.id, {})
    expect(declined.state).toBe('unassigned')
    return recorded.ride.id
  }

  const todayId = await declinedRide('Danas Klara', `${calendar}T14:00`)
  const tomorrowId = await declinedRide('Sutra Klara', `${tomorrow}T12:00`)
  const laterId = await declinedRide('Kasnije Klara', `${later}T12:00`)

  const foreign = await tenant('ohm-decline-b', 'Iva Admin')
  const foreignDriverUserId = await addMember(foreign.tenantId, 'ohm-decline-b-driver@example.test', 'Strani Vozač', 'driver')
  const foreignAdmin = await signIn('ohm-decline-b-admin@example.test')
  const foreignDriverSession = await signIn('ohm-decline-b-driver@example.test')
  const foreignClient = await createClient(foreignAdmin, { name: 'Agencija Juga', kind: 'agency' })
  const foreignStart = await createLocation(foreignAdmin, { name: 'Zračna luka Split', kind: 'airport' })
  const foreignEnd = await createLocation(foreignAdmin, { name: 'Hotel Park', kind: 'hotel' })
  const foreignDriver = await createDriver(foreignAdmin, {
    name: 'Strani Vozač',
    kind: 'own',
    phone: '+385911112482',
    drivingLicenceExpiresOn: '2030-01-01',
    transportLicenceExpiresOn: '2030-06-01',
    memberUserId: foreignDriverUserId,
  })
  const foreignVehicle = await createVehicle(foreignAdmin, {
    registrationPlate: 'ST248BB',
    kind: 'fixed',
    seatCount: 4,
    registrationExpiresOn: '2030-01-01',
    technicalInspectionExpiresOn: '2030-01-01',
    insuranceExpiresOn: '2030-01-01',
  })
  const foreignRecorded = await createTransfer(foreignAdmin, {
    externalId: crypto.randomUUID(),
    clientId: foreignClient.id,
    pickupAt: instantFromWallClock(`${calendar}T15:00`, zone).toISOString(),
    startLocationId: foreignStart.id,
    endLocationId: foreignEnd.id,
    passengerCount: 1,
    guestName: 'Strana Gošća',
    price: 10,
    payment: 'cash',
    airportMark: false,
    luggageCount: 0,
    childSeatCount: 0,
  })
  await assignRide(foreignAdmin, { rideId: foreignRecorded.ride.id, driverId: foreignDriver.id, vehicleId: foreignVehicle.id, version: 0 })
  await declineRide(foreignDriverSession, foreignRecorded.ride.id, {})

  const audits = await auditCount(created.tenantId)
  const snapshot = officeHomeSchema.parse(await readOfficeHome(admin, now))
  expect(officeHomeSchema.parse(await readOfficeHome(dispatcher, now))).toEqual(snapshot)
  expect(await auditCount(created.tenantId)).toBe(audits)

  expect(snapshot.unassigned.map(row => ({
    rideId: row.rideId,
    guestName: row.guestName,
    declineAlerts: row.declineAlerts,
  }))).toEqual([
    { rideId: todayId, guestName: 'Danas Klara', declineAlerts: [{ driverName: 'Marko Odbio' }] },
    { rideId: tomorrowId, guestName: 'Sutra Klara', declineAlerts: [{ driverName: 'Marko Odbio' }] },
    { rideId: laterId, guestName: 'Kasnije Klara', declineAlerts: [{ driverName: 'Marko Odbio' }] },
  ])
  expect(snapshot.waitingOnAcceptance.every(row => !('declineAlerts' in row))).toBe(true)
  expect(snapshot.inProgress.every(row => !('declineAlerts' in row))).toBe(true)

  const http = await call(admin)
  expect(http.status).toBe(200)
  // The route uses the real clock, so the alarm flag can differ from `now`.
  // The decline name does not.
  expect(officeHomeSchema.parse(await http.json()).unassigned.map(row => ({
    rideId: row.rideId,
    declineAlerts: row.declineAlerts,
  }))).toEqual([
    { rideId: todayId, declineAlerts: [{ driverName: 'Marko Odbio' }] },
    { rideId: tomorrowId, declineAlerts: [{ driverName: 'Marko Odbio' }] },
    { rideId: laterId, declineAlerts: [{ driverName: 'Marko Odbio' }] },
  ])

  const refused = await call(driverSession)
  expect(refused.status).toBe(403)
  const refusedBody = await refused.text()
  expect(refusedBody).not.toContain('Marko Odbio')
  expect(refusedBody).not.toContain('Danas Klara')
  expect(refusedBody).not.toContain('Strana Gošća')
  await expect(readOfficeHome(driverSession, now)).rejects.toMatchObject({ statusCode: 403 })

  const hidden = JSON.stringify(await readOfficeHome(admin, now))
  expect(hidden).not.toContain('Strani Vozač')
  expect(hidden).not.toContain('Strana Gošća')
  const foreignHome = JSON.stringify(await readOfficeHome(foreignAdmin, now))
  expect(foreignHome).not.toContain('Marko Odbio')
  expect(foreignHome).not.toContain('Danas Klara')
  expect(foreignHome).toContain('Strani Vozač')

  // Decline leaves the version from the first assign. This save was opened after that.
  await assignRide(admin, { rideId: todayId, driverId: driver.id, vehicleId: vehicle.id, version: 1 })
  const again = officeHomeSchema.parse(await readOfficeHome(admin, now))
  expect(again.unassigned.map(row => row.rideId)).toEqual([tomorrowId, laterId])
  expect(JSON.stringify(again)).not.toContain(todayId)
  expect(again.unassigned.map(row => row.declineAlerts)).toEqual([
    [{ driverName: 'Marko Odbio' }],
    [{ driverName: 'Marko Odbio' }],
  ])

  const stored = await auditText(created.tenantId)
  expect(stored).not.toContain('Marko Odbio')
  expect(stored).not.toContain('Danas Klara')
  expect(stored).not.toContain('Sutra Klara')
  expect(stored).not.toContain('Kasnije Klara')
  expect(await auditText(foreign.tenantId)).not.toContain('Strani Vozač')
  expect(await auditText(foreign.tenantId)).not.toContain('Strana Gošća')
})

it('lists handoffs waiting on Partner confirmation through both routes, and a driver is refused', async () => {
  const created = await tenant('ohm-await', 'Hana Admin')
  await addMember(created.tenantId, 'ohm-await-dispatcher@example.test', 'Dino Dispatcher', 'dispatcher')
  await addMember(created.tenantId, 'ohm-await-driver@example.test', 'Drago Driver', 'driver')
  const admin = await signIn('ohm-await-admin@example.test')
  const dispatcher = await signIn('ohm-await-dispatcher@example.test')
  const driver = await signIn('ohm-await-driver@example.test')
  await tenant('ohm-await-other', 'Iva Admin')
  const outsider = await signIn('ohm-await-other-admin@example.test')

  const calendar = calendarDateInTimeZone(zone, new Date())
  const previous = addCalendarDays(calendar, -1)
  const next = addCalendarDays(calendar, 1)
  const now = instantFromWallClock(`${calendar}T12:00`, zone)
  const client = await createClient(admin, { name: 'Agencija Mora', kind: 'agency' })
  const start = await createLocation(admin, { name: 'Polazna zračna luka', kind: 'airport' })
  const end = await createLocation(admin, { name: 'Hotel Primjer', kind: 'hotel' })
  const partner = await createPartner(admin, { name: 'Mora Transfer' })
  const otherClient = await createClient(outsider, { name: 'Tuđa Agencija', kind: 'agency' })
  const otherStart = await createLocation(outsider, { name: 'Tuđi polazak', kind: 'address' })
  const otherEnd = await createLocation(outsider, { name: 'Tuđi dolazak', kind: 'hotel' })
  const otherPartner = await createPartner(outsider, { name: 'Tuđi prijevoz' })

  async function record(session: Headers, guestName: string, wall: string, places: {
    clientId: string
    startLocationId: string
    endLocationId: string
  }) {
    const recorded = await createTransfer(session, {
      externalId: crypto.randomUUID(),
      clientId: places.clientId,
      pickupAt: instantFromWallClock(wall, zone).toISOString(),
      startLocationId: places.startLocationId,
      endLocationId: places.endLocationId,
      passengerCount: 1,
      guestName,
      price: 10,
      payment: 'cash',
      airportMark: false,
      luggageCount: 0,
      childSeatCount: 0,
    })
    return recorded.ride.id
  }

  const places = { clientId: client.id, startLocationId: start.id, endLocationId: end.id }
  const soonId = await record(admin, 'Soon Ana', `${calendar}T13:00`, places)
  const laterId = await record(admin, 'Later Ivo', `${calendar}T18:00`, places)
  const tomorrowId = await record(admin, 'Tomorrow Eva', `${next}T09:00`, places)
  const confirmedId = await record(admin, 'Confirmed Mia', `${calendar}T15:00`, places)
  const pastId = await record(admin, 'Past Luka', `${previous}T12:00`, places)
  const foreignId = await record(outsider, 'Foreign Tea', `${calendar}T14:00`, {
    clientId: otherClient.id,
    startLocationId: otherStart.id,
    endLocationId: otherEnd.id,
  })

  await handOffRide(admin, soonId, { partnerId: partner.id, version: 0 })
  await handOffRide(admin, laterId, { partnerId: partner.id, version: 0 })
  await handOffRide(admin, tomorrowId, { partnerId: partner.id, version: 0 })
  await handOffRide(admin, confirmedId, { partnerId: partner.id, version: 0, partnerConfirmed: true })
  await handOffRide(admin, pastId, { partnerId: partner.id, version: 0 })
  await handOffRide(outsider, foreignId, { partnerId: otherPartner.id, version: 0 })

  const home = officeHomeSchema.parse(await (await callAt('/api/office-home', admin, now)).json())
  const same = officeHomeSchema.parse(await (await callAt('/api/office-home', dispatcher, now)).json())
  expect(same.awaitingPartnerConfirmation.map(row => row.guestName)).toEqual(
    home.awaitingPartnerConfirmation.map(row => row.guestName),
  )
  expect(home.awaitingPartnerConfirmation.map(row => row.guestName)).toEqual([
    'Soon Ana',
    'Later Ivo',
    'Tomorrow Eva',
  ])
  expect(home.awaitingPartnerConfirmation.every(row => !('unclosedMark' in row) && !('unassignedAlarm' in row))).toBe(true)
  expect(home.counts).toMatchObject({
    rides: 3,
    handedOff: 3,
    unassigned: 0,
    waitingOnAcceptance: 0,
    inProgress: 0,
  })
  expect(
    home.counts.unassigned
    + home.counts.waitingOnAcceptance
    + home.counts.assignedNotStarted
    + home.counts.inProgress
    + home.counts.handedOff
    + home.counts.done
    + home.counts.noShow
    + home.counts.cancelled,
  ).toBe(home.counts.rides)

  const filtered = transferDaySchema.parse(await (await callAt(
    `/api/transfers?date=${calendar}&filter=awaitingPartner`,
    admin,
    now,
  )).json())
  expect(filtered.rides.map(ride => ride.rideId)).toEqual(home.awaitingPartnerConfirmation.map(row => row.rideId))
  expect(filtered.rides.map(ride => ride.guestName)).not.toContain('Confirmed Mia')
  expect(filtered.rides.map(ride => ride.guestName)).not.toContain('Past Luka')
  expect(filtered.rides.map(ride => ride.guestName)).not.toContain('Foreign Tea')

  const hidden = officeHomeSchema.parse(await (await callAt('/api/office-home', outsider, now)).json())
  expect(hidden.awaitingPartnerConfirmation.map(row => row.guestName)).toEqual(['Foreign Tea'])
  expect(JSON.stringify(hidden)).not.toContain('Soon Ana')
  const hiddenFilter = transferDaySchema.parse(await (await callAt(
    `/api/transfers?filter=awaitingPartner`,
    outsider,
    now,
  )).json())
  expect(hiddenFilter.rides.map(ride => ride.rideId)).toEqual([foreignId])

  const refusedHome = await callAt('/api/office-home', driver, now)
  expect(refusedHome.status).toBe(403)
  const refusedFilter = await callAt(`/api/transfers?filter=awaitingPartner`, driver, now)
  expect(refusedFilter.status).toBe(403)
  const badFilter = await callAt('/api/transfers?filter=waiting', admin, now)
  expect(badFilter.status).toBe(400)

  const before = home.counts
  await recordPartnerConfirmation(dispatcher, soonId, { version: 1 })
  const after = officeHomeSchema.parse(await (await callAt('/api/office-home', admin, now)).json())
  expect(after.counts).toEqual(before)
  expect(after.awaitingPartnerConfirmation.map(row => row.guestName)).toEqual(['Later Ivo', 'Tomorrow Eva'])
  const afterFilter = transferDaySchema.parse(await (await callAt(
    `/api/transfers?filter=awaitingPartner`,
    dispatcher,
    now,
  )).json())
  expect(afterFilter.rides.map(ride => ride.rideId)).toEqual(after.awaitingPartnerConfirmation.map(row => row.rideId))
})

function callAt(path: string, session: Headers, now: Date) {
  const headers = new Headers(session)
  headers.set('x-office-now', now.toISOString())
  return callHome(new Request(`http://localhost${path}`, {
    method: 'GET',
    headers,
  }))
}

async function auditText(tenantId: string): Promise<string> {
  const result = await ownerPool.query<{ data: unknown }>(
    `select data from app.audit_entry where tenant_id = $1`,
    [tenantId],
  )
  return JSON.stringify(result.rows)
}
