import type { TenantRole } from '../../shared'
import { loadEnvFile } from 'node:process'
import { hashPassword } from 'better-auth/crypto'
import { createApp, toWebHandler } from 'h3'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { addCalendarDays, calendarDateInTimeZone, formatInstant, instantFromWallClock, operationalDateInTimeZone } from '../../shared'
import { captureLogs } from '../core/testing'
import { createClient } from '../modules/clients'
import { archiveDriver, createDriver, updateDriver } from '../modules/drivers'
import { createLocation } from '../modules/locations'
import { createPartner } from '../modules/partners'
import { setRosterDay } from '../modules/roster'
import { closeTenantRuntime, createTenant, handleAuthRequest, updateUserLocale, withTenantFromSession } from '../modules/tenancy'
import { assignRide as assignRideRaw, cancelRide, changeVehicle as changeVehicleRaw, clearRide as clearRideRaw, createTransfer, handOffRide, listTransferDay, listUpcomingRides, readOfficeHome, reassignRide as reassignRideRaw, refreshFlightLandings } from '../modules/transfers'
import { archiveVehicle, createVehicle } from '../modules/vehicles'
import postAcceptByPhone from './rides/[id]/accept-by-phone.post'
import postAccept from './rides/[id]/accept.post'
import postAssign from './rides/[id]/assign.post'
import postCancel from './rides/[id]/cancel.post'
import postClear from './rides/[id]/clear.post'
import postDecline from './rides/[id]/decline.post'
import postDone from './rides/[id]/done.post'
import postLanding from './rides/[id]/landing.post'
import postNoShow from './rides/[id]/no-show.post'
import postReassign from './rides/[id]/reassign.post'
import getRosterVehicle from './rides/[id]/roster-vehicle.get'
import postVehicle from './rides/[id]/vehicle.post'

/**
 * POST /api/rides/:id/assign, GET /api/rides/:id/roster-vehicle,
 * POST /api/rides/:id/accept, POST /api/rides/:id/accept-by-phone,
 * POST /api/rides/:id/done, POST /api/rides/:id/no-show, POST /api/rides/:id/cancel, POST /api/rides/:id/decline,
 * and POST /api/rides/:id/landing.
 * An invalid body is answered before a session exists. The role cases use a
 * real sign-in. The composite foreign key is also tried as the app role.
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
const databaseUrl = required('DATABASE_URL')
const password = 'assign-http-password'
const phone = '+385911110099'
const plate = 'ZG1001AA'
const guest = 'Ana Anić'
const authPool = new pg.Pool({ connectionString: authDatabaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateDatabaseUrl })
const appPool = new pg.Pool({ connectionString: databaseUrl })
const authUrl = required('BETTER_AUTH_URL')

const app = createApp()
app.use('/api/rides', (event) => {
  const pathOnly = (event.path.split('?')[0] ?? '/').replace(/\/$/, '')
  const marker = '/api/rides/'
  const relative = pathOnly.includes(marker)
    ? pathOnly.slice(pathOnly.indexOf(marker) + marker.length)
    : pathOnly.replace(/^\//, '')
  const [id, action] = relative.split('/')
  event.context.params = { id: id ?? '' }
  if (action === 'assign' && event.method === 'POST')
    return postAssign(event)
  if (action === 'vehicle' && event.method === 'POST')
    return postVehicle(event)
  if (action === 'clear' && event.method === 'POST')
    return postClear(event)
  if (action === 'reassign' && event.method === 'POST')
    return postReassign(event)
  if (action === 'accept' && event.method === 'POST')
    return postAccept(event)
  if (action === 'accept-by-phone' && event.method === 'POST')
    return postAcceptByPhone(event)
  if (action === 'done' && event.method === 'POST')
    return postDone(event)
  if (action === 'no-show' && event.method === 'POST')
    return postNoShow(event)
  if (action === 'cancel' && event.method === 'POST')
    return postCancel(event)
  if (action === 'decline' && event.method === 'POST')
    return postDecline(event)
  if (action === 'landing' && event.method === 'POST')
    return postLanding(event)
  if (action === 'roster-vehicle' && event.method === 'GET')
    return getRosterVehicle(event)
  return new Response('Not Found', { status: 404 })
})
const callRides = toWebHandler(app)

beforeAll(async () => {
  const owner = await ownerPool.connect()
  const auth = await authPool.connect()
  try {
    await owner.query('begin')
    await owner.query(`delete from app.mail_outbox where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query(`delete from app.ride_alert where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query(`delete from app.rides where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query(`delete from app.roster where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query(`delete from app.transfers where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query(`delete from app.drivers where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query(`delete from app.vehicles where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query(`delete from app.locations where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query(`delete from app.clients where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query(`delete from app.tenant_settings where tenant_id::text in (
      select id from auth.organization where slug like 'hasg-%'
    )`)
    await owner.query('commit')
    await auth.query('begin')
    await auth.query(`delete from auth.session where user_id in (select id from auth."user" where email like 'hasg-%@example.test')`)
    await auth.query(`delete from auth.member where user_id in (select id from auth."user" where email like 'hasg-%@example.test')`)
    await auth.query(`delete from auth."user" where email like 'hasg-%@example.test'`)
    await auth.query(`delete from auth.organization where slug like 'hasg-%'`)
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
  await appPool.end()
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

/**
 * The production body requires `version`. These tests chain commands, so a
 * body that omits it sends the version stored now. An explicit `version`,
 * including `undefined`, is the opened form and is left alone.
 */
async function versionForRide(rideId: string): Promise<number> {
  const result = await ownerPool.query<{ version: number }>(
    `select t.version
     from app.transfers as t
     join app.rides as r on r.transfer_id = t.id and r.tenant_id = t.tenant_id
     where r.id = $1`,
    [rideId],
  )
  return Number(result.rows[0]?.version ?? 0)
}

async function bodyWithOpenedVersion(method: string, path: string, body: unknown): Promise<unknown> {
  if (method !== 'POST' || body === null || typeof body !== 'object' || Array.isArray(body))
    return body
  const match = /^\/api\/rides\/([^/]+)\/(?:assign|reassign|vehicle|clear)$/.exec(path)
  if (!match)
    return body
  const record = body as Record<string, unknown>
  if ('version' in record)
    return body
  // A path that is not a Ride id is refused by the route. Do not ask Postgres to cast it.
  const rideId = match[1] ?? ''
  const version = /^[0-9a-f-]{36}$/i.test(rideId) ? await versionForRide(rideId) : 0
  return { ...record, version }
}

async function call(method: string, path: string, session?: Headers, body?: unknown) {
  const sent = await bodyWithOpenedVersion(method, path, body)
  const headers = new Headers(session)
  if (sent !== undefined)
    headers.set('content-type', 'application/json')
  return callRides(new Request(`http://localhost${path}`, {
    method,
    headers,
    body: sent === undefined ? undefined : JSON.stringify(sent),
  }))
}

async function assignRide(
  headers: Headers,
  input: { rideId: string, driverId: string, vehicleId: string, confirm?: boolean, version?: number },
  delivery?: Parameters<typeof assignRideRaw>[2],
) {
  const version = 'version' in input ? input.version : await versionForRide(input.rideId)
  return assignRideRaw(headers, { ...input, version }, delivery)
}

async function changeVehicle(
  headers: Headers,
  input: { rideId: string, vehicleId: string, confirm?: boolean, version?: number },
  delivery?: Parameters<typeof changeVehicleRaw>[2],
) {
  const version = 'version' in input ? input.version : await versionForRide(input.rideId)
  return changeVehicleRaw(headers, { ...input, version }, delivery)
}

async function reassignRide(
  headers: Headers,
  input: { rideId: string, driverId: string, vehicleId: string, confirm?: boolean, version?: number },
  delivery?: Parameters<typeof reassignRideRaw>[2],
) {
  const version = 'version' in input ? input.version : await versionForRide(input.rideId)
  return reassignRideRaw(headers, { ...input, version }, delivery)
}

async function clearRide(
  headers: Headers,
  rideId: string,
  body: { version?: number } = {},
  delivery?: Parameters<typeof clearRideRaw>[3],
) {
  const version = 'version' in body ? body.version : await versionForRide(rideId)
  return clearRideRaw(headers, rideId, { ...body, version }, delivery)
}

async function withAppTenant<T>(tenantId: string, run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await appPool.connect()
  try {
    await client.query('begin')
    await client.query('select set_config(\'app.tenant_id\', $1, true)', [tenantId])
    const result = await run(client)
    await client.query('commit')
    return result
  }
  catch (error) {
    await client.query('rollback')
    throw error
  }
  finally {
    client.release()
  }
}

const driverBody = {
  name: 'Marko Vozač',
  kind: 'own' as const,
  phone,
  drivingLicenceExpiresOn: '2030-01-01',
  transportLicenceExpiresOn: '2030-06-01',
}

function vehicleBody(registrationPlate: string) {
  return {
    registrationPlate,
    kind: 'fixed' as const,
    seatCount: 4,
    registrationExpiresOn: '2030-01-01',
    technicalInspectionExpiresOn: '2030-01-01',
    insuranceExpiresOn: '2030-01-01',
  }
}

async function rideRow(rideId: string) {
  const result = await ownerPool.query<{
    state: string
    driver_id: string | null
    vehicle_id: string | null
    must_accept: boolean | null
  }>(
    `select state, driver_id, vehicle_id, must_accept from app.rides where id = $1`,
    [rideId],
  )
  return result.rows[0]
}

async function versionOf(rideId: string) {
  const result = await ownerPool.query<{
    version: number
    data_changed_at: Date | null
    data_changed_by: string | null
  }>(
    `select t.version, t.data_changed_at, t.data_changed_by
     from app.transfers as t
     join app.rides as r on r.transfer_id = t.id and r.tenant_id = t.tenant_id
     where r.id = $1`,
    [rideId],
  )
  const row = result.rows[0]
  if (!row)
    throw new Error('missing transfer')
  return { ...row, version: Number(row.version) }
}

async function auditCount(tenantId: string) {
  const result = await ownerPool.query<{ count: string }>(
    `select count(*) from app.audit_entry where tenant_id = $1`,
    [tenantId],
  )
  return Number(result.rows[0]?.count)
}

async function assignmentAudits(tenantId: string) {
  const result = await ownerPool.query<{ actor_user_id: string, data: { rideId?: string, fields?: string[] } }>(
    `select actor_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text = 'ride.assigned'
     order by occurred_at, id`,
    [tenantId],
  )
  return result.rows
}

async function office(slug: string) {
  const created = await tenant(slug, 'Hana Admin')
  const dispatcherId = await addMember(created.tenantId, `${slug}-dispatcher@example.test`, 'Dino Dispatcher', 'dispatcher')
  const dispatcher = await signIn(`${slug}-dispatcher@example.test`)
  const admin = await signIn(`${slug}-admin@example.test`)
  const client = await createClient(dispatcher, { name: 'Agencija Mora', kind: 'agency' })
  const start = await createLocation(dispatcher, { name: 'Zračna luka Izmišljena', kind: 'airport' })
  const end = await createLocation(dispatcher, { name: 'Hotel Park', kind: 'hotel' })
  return { ...created, dispatcherId, dispatcher, admin, client, start, end }
}

/**
 * Local midnight of a Zagreb calendar day a few days ahead, and one minute
 * before it. The roster keeps that calendar date. The Ride day bound is
 * 05:00 and is not used here. Both instants stay inside the pickup window.
 */
function zagrebMidnightBoundary() {
  const day = addCalendarDays(calendarDateInTimeZone('Europe/Zagreb', new Date()), 3)
  const midnight = instantFromWallClock(`${day}T00:00`, 'Europe/Zagreb')
  return {
    day,
    previous: addCalendarDays(day, -1),
    beforePickup: new Date(midnight.getTime() - 60 * 1000).toISOString(),
    afterPickup: midnight.toISOString(),
  }
}

/**
 * Zagreb wall time a few days ahead. A fixed October instant ages out of
 * the pickup window. 00:30 local is the clock the work-order mail names.
 */
const mailDay = addCalendarDays(calendarDateInTimeZone('Europe/Zagreb', new Date()), 4)
function mailPickup(dayOffset: number, time: string): string {
  return instantFromWallClock(`${addCalendarDays(mailDay, dayOffset)}T${time}`, 'Europe/Zagreb').toISOString()
}
const midnightDeparture = formatInstant(
  instantFromWallClock(`${mailDay}T00:30`, 'Europe/Zagreb'),
  'Europe/Zagreb',
  'hr',
)

/** Keep the gap from 2026-11-02T10:00Z, on a clock two days ahead. */
const overlapOriginMs = Date.parse('2026-11-02T10:00:00.000Z')
const overlapBaseMs = Date.now() + 2 * 24 * 60 * 60 * 1000
function overlapAt(iso: string): string {
  return new Date(overlapBaseMs + (Date.parse(iso) - overlapOriginMs)).toISOString()
}

function transferBody(world: Awaited<ReturnType<typeof office>>, pickupAt: string) {
  return {
    // Fresh entry key. The create stays idempotent once the key is required.
    externalId: crypto.randomUUID(),
    clientId: world.client.id,
    pickupAt,
    startLocationId: world.start.id,
    endLocationId: world.end.id,
    passengerCount: 1,
    guestName: guest,
    price: 10,
    payment: 'cash' as const,
    airportMark: false,
    luggageCount: 0,
    childSeatCount: 0,
  }
}

it('refuses a body that names only a Driver or only a Vehicle, and no session is 401', async () => {
  const world = await office('hasg-body')
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 60 * 60 * 1000).toISOString()))
  const driver = await createDriver(world.dispatcher, driverBody)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody(plate))
  const before = await assignmentAudits(world.tenantId)

  const onlyDriver = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, { driverId: driver.id })
  expect(onlyDriver.status).toBe(400)
  expect(await onlyDriver.text()).not.toContain(phone)

  const onlyVehicle = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, { vehicleId: vehicle.id })
  expect(onlyVehicle.status).toBe(400)

  expect((await call('POST', '/api/rides/not-a-ride/assign', world.dispatcher, { driverId: driver.id, vehicleId: vehicle.id })).status).toBe(400)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, undefined, { driverId: driver.id, vehicleId: vehicle.id })).status).toBe(401)
  expect((await call('GET', `/api/rides/${recorded.ride.id}/roster-vehicle?driverId=${driver.id}`)).status).toBe(401)

  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })
  expect(await assignmentAudits(world.tenantId)).toEqual(before)
})

it('a driver cannot assign, and a dispatcher assign copies must-accept and names the actor', async () => {
  const world = await office('hasg-copy')
  await addMember(world.tenantId, 'hasg-copy-driver@example.test', 'Drago Driver', 'driver')
  const driverSession = await signIn('hasg-copy-driver@example.test')
  const driver = await createDriver(world.dispatcher, driverBody)
  await updateDriver(world.admin, driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG1002AA'))
  const firstPickup = new Date(Date.now() + 2 * 60 * 60 * 1000)
  const first = await createTransfer(world.dispatcher, transferBody(world, firstPickup.toISOString()))
  const second = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString()))
  // A dispatcher pre-fill would return this Vehicle. The driver must not.
  await setRosterDay(world.dispatcher, {
    rosterDate: calendarDateInTimeZone('Europe/Zagreb', firstPickup),
    driverId: driver.id,
    vehicleId: vehicle.id,
  })

  const refused = await call('POST', `/api/rides/${first.ride.id}/assign`, driverSession, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })
  expect(refused.status).toBe(403)
  expect(await refused.text()).not.toContain(phone)
  expect(await rideRow(first.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, vehicle_id: null })
  expect(await assignmentAudits(world.tenantId)).toEqual([])

  const rosterRead = await call('GET', `/api/rides/${first.ride.id}/roster-vehicle?driverId=${driver.id}`, driverSession)
  expect(rosterRead.status).toBe(403)
  expect(await rosterRead.text()).not.toContain(vehicle.id)
  expect(await rideRow(first.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, vehicle_id: null })

  const assigned = await call('POST', `/api/rides/${first.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })
  expect(assigned.status).toBe(200)
  expect(await assigned.json()).toEqual({
    ride: {
      id: first.ride.id,
      transferId: first.transfer.id,
      state: 'assigned',
      driverId: driver.id,
      vehicleId: vehicle.id,
      mustAccept: true,
    },
    workOrders: [{ driverId: driver.id, outcome: 'no_email' }],
    relocationWarnings: [],
  })
  const audits = await assignmentAudits(world.tenantId)
  expect(audits).toHaveLength(1)
  expect(audits[0]?.actor_user_id).toBe(world.dispatcherId)
  expect(audits[0]?.data).toEqual({
    rideId: first.ride.id,
    driverId: driver.id,
    vehicleId: vehicle.id,
    fields: ['state', 'driverId', 'vehicleId', 'mustAccept'],
  })
  expect(JSON.stringify(audits[0]?.data)).not.toContain(phone)
  expect(JSON.stringify(audits[0]?.data)).not.toContain(guest)

  await updateDriver(world.admin, driver.id, { mustAccept: false })
  expect(await rideRow(first.ride.id)).toMatchObject({ must_accept: true, state: 'assigned' })

  const again = await call('POST', `/api/rides/${first.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })
  expect(again.status).toBe(409)
  expect(await again.text()).toContain('ride_not_unassigned')
  expect(await assignmentAudits(world.tenantId)).toHaveLength(1)

  const later = await call('POST', `/api/rides/${second.ride.id}/assign`, world.admin, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })
  expect(later.status).toBe(200)
  expect(await later.json()).toMatchObject({ ride: { mustAccept: false }, workOrders: [{ driverId: driver.id, outcome: 'no_email' }] })
})

it('an overlapping assign is 409 and writes nothing, and another Tenant Ride is not visible', async () => {
  const world = await office('hasg-ovlp')
  const other = await office('hasg-ovlp-b')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911110184' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG184AA'))
  await createDriver(world.dispatcher, { ...driverBody, phone: '+385911110186' })
  await createVehicle(world.dispatcher, vehicleBody('ZG184CC'))
  const otherDriver = await createDriver(other.dispatcher, { ...driverBody, phone: '+385911110185' })
  const otherVehicle = await createVehicle(other.dispatcher, vehicleBody('ZG184BB'))
  const held = await createTransfer(world.dispatcher, transferBody(world, overlapAt('2026-11-02T10:00:00.000Z')))
  const next = await createTransfer(world.dispatcher, transferBody(world, overlapAt('2026-11-02T10:30:00.000Z')))
  const foreign = await createTransfer(other.dispatcher, transferBody(other, overlapAt('2026-11-02T10:00:00.000Z')))
  expect((await call('POST', `/api/rides/${held.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${foreign.ride.id}/assign`, other.dispatcher, {
    driverId: otherDriver.id,
    vehicleId: otherVehicle.id,
  })).status).toBe(200)

  const refused = await call('POST', `/api/rides/${next.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })
  expect(refused.status).toBe(409)
  expect(await refused.text()).toContain('ride_overlap')
  expect(await rideRow(next.ride.id)).toEqual({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })
  expect(await assignmentAudits(world.tenantId)).toHaveLength(1)

  // The occupation read is this session’s assigned and accepted rows. RLS hides the other Tenant.
  const seen = await withAppTenant(world.tenantId, async (client) => {
    const result = await client.query<{ id: string }>(
      `select r.id from app.rides as r where r.state in ('assigned', 'accepted')`,
    )
    return result.rows.map(row => row.id)
  })
  expect(seen).toContain(held.ride.id)
  expect(seen).not.toContain(foreign.ride.id)
})

it('emails an assigned work order in the tenant locale, and a rejected send leaves the Ride assigned', async () => {
  const world = await office('hasg-order')
  await updateUserLocale(world.dispatcher, 'en')
  const address = 'ana-order@example.test'
  const guestName = 'Gost Tajna'
  const tabla = 'TABLA-TAJNA'
  const plate = 'ZG9ORDER'
  const driver = await createDriver(world.dispatcher, {
    ...driverBody,
    phone: '+385911110088',
    email: address,
  })
  const vehicle = await createVehicle(world.dispatcher, {
    ...vehicleBody(plate),
    description: 'Mercedes Vito',
  })
  const recorded = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(0, '00:30')),
    guestName,
    passengerCount: 2,
    luggageCount: 1,
    flightNumber: 'OU412',
    price: 77.5,
    tabla,
    note: 'Napomena za vozača',
  })
  const sent: Array<{ to: string, subject: string, text: string, html: string }> = []
  const assigned = await assignRide(world.dispatcher, {
    rideId: recorded.ride.id,
    driverId: driver.id,
    vehicleId: vehicle.id,
  }, {
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder(mail) {
        sent.push(mail)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(assigned.ride).toMatchObject({ state: 'assigned', driverId: driver.id, mustAccept: false })
  expect(assigned.workOrders).toEqual([{ driverId: driver.id, outcome: 'sent' }])
  expect(JSON.stringify(assigned)).not.toContain(address)
  expect(sent).toHaveLength(1)
  expect(sent[0]?.to).toBe(address)
  expect(sent[0]?.subject).toBe(`Dodijeljeno · ${midnightDeparture} · Zračna luka Izmišljena`)
  expect(sent[0]?.text).toContain('Gost: Gost Tajna')
  expect(sent[0]?.text).toContain('Tabla: TABLA-TAJNA')
  expect(sent[0]?.text).toContain('Let: OU412')
  expect(sent[0]?.text).toContain('Odredište: Hotel Park')
  expect(sent[0]?.text).toContain('Klijent: Agencija Mora')
  expect(sent[0]?.text).toContain('Vozilo: Mercedes Vito')
  expect(sent[0]?.text).toContain('Registracija: ZG9ORDER')
  expect(sent[0]?.text).toContain('Napomena: Napomena za vozača')
  expect(sent[0]?.text).toContain('Cijena: 77,50')
  expect(sent[0]?.text).toContain('Plaćanje: Gotovina')
  expect(sent[0]?.text).not.toContain('Grupa')
  expect(sent[0]?.text).not.toContain('Referenca')
  expect(sent[0]?.html).not.toContain('href=')
  expect(sent[0]?.text.toLowerCase()).not.toContain('prihvat')
  const audits = await assignmentAudits(world.tenantId)
  expect(audits).toHaveLength(1)
  expect(audits[0]?.data).toEqual({
    rideId: recorded.ride.id,
    driverId: driver.id,
    vehicleId: vehicle.id,
    fields: ['state', 'driverId', 'vehicleId', 'mustAccept'],
  })
  expect(JSON.stringify(audits)).not.toContain(address)
  expect(JSON.stringify(audits)).not.toContain(guestName)

  const logs = captureLogs()
  const failedRide = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(1, '00:30')),
    guestName,
    price: 77.5,
    tabla,
  })
  const failed = await assignRide(world.dispatcher, {
    rideId: failedRide.ride.id,
    driverId: driver.id,
    vehicleId: vehicle.id,
  }, {
    logger: logs.logger,
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder() {
        throw new Error(`rejected ${address} ${guestName} ${tabla} ${plate}`)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(failed.workOrders).toEqual([{ driverId: driver.id, outcome: 'failed' }])
  expect(await rideRow(failedRide.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
  })
  expect(await assignmentAudits(world.tenantId)).toHaveLength(2)
  const [line] = logs.lines()
  const text = JSON.stringify(line)
  expect(text).toContain(failedRide.ride.id)
  expect(text).toContain(driver.id)
  expect(text).not.toContain(address)
  expect(text).not.toContain(guestName)
  expect(text).not.toContain(tabla)
  expect(text).not.toContain(plate)
  expect(text).not.toContain('77.50')
  expect(text).not.toContain('77,50')
})

it('emails each vehicle of a group its own count and reference, and an extra vehicle has no price', async () => {
  const world = await office('hasg-group-order')
  const address = 'ana-group@example.test'
  const driver = await createDriver(world.dispatcher, {
    ...driverBody,
    name: 'Ana Grupa',
    phone: '+385911114670',
    email: address,
  })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG467AA'))
  const sent: Array<{ to: string, subject: string, text: string }> = []
  const mailer = {
    async sendInvitation() {},
    async sendWorkOrder(mail: { to: string, subject: string, text: string }) {
      sent.push(mail)
    },
    async notifyArrivalMoved() {},
    async notifyFlightWillNotArrive() {},
    async sendPasswordChanged() {},
    async sendPasswordReset() {},
  }
  const main = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(0, '10:00')),
    guestName: 'Iva Glavni',
    passengerCount: 3,
    price: 40,
    payment: 'cash',
    clientReference: 'V-19',
  })
  const extraCash = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(0, '14:00')),
    guestName: 'Iva Dodatna',
    passengerCount: 2,
    price: 0,
    payment: 'cash',
    clientReference: 'V-19',
    mainTransferId: main.transfer.id,
    groupPassengerCount: 8,
    mainVersion: 0,
  })
  const extraCard = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(0, '18:00')),
    guestName: 'Iva Plastika',
    passengerCount: 1,
    price: 0,
    payment: 'card',
    clientReference: 'V-19',
    mainTransferId: main.transfer.id,
  })
  const extraInvoice = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(0, '22:00')),
    guestName: 'Iva Racun',
    passengerCount: 4,
    price: 0,
    payment: 'invoice_to_agency',
    clientReference: 'V-19',
    mainTransferId: main.transfer.id,
  })

  async function mailed(recorded: { ride: { id: string } }) {
    const assigned = await assignRide(world.dispatcher, {
      rideId: recorded.ride.id,
      driverId: driver.id,
      vehicleId: vehicle.id,
    }, { mailer })
    expect(assigned.workOrders).toEqual([{ driverId: driver.id, outcome: 'sent' }])
    expect(JSON.stringify(assigned)).not.toContain(address)
    const text = sent.at(-1)?.text ?? ''
    expect(text).toContain('Referenca naručitelja: V-19')
    expect(text).toContain('\nGrupa\n')
    expect(text).not.toContain('Putnici: 8')
    expect(text).not.toContain('Naručeno')
    return text
  }

  const mainText = await mailed(main)
  expect(mainText).toContain('Putnici: 3')
  expect(mainText).toContain('Cijena: 40,00')
  expect(mainText).toContain('Plaćanje: Gotovina')
  const cashText = await mailed(extraCash)
  expect(cashText).toContain('Putnici: 2')
  expect(cashText).not.toContain('Cijena')
  expect(cashText).not.toContain('Plaćanje')
  expect(cashText).not.toContain('Gotovina')
  expect(cashText).not.toContain('0,00')
  const cardText = await mailed(extraCard)
  expect(cardText).toContain('Putnici: 1')
  expect(cardText).not.toContain('Cijena')
  expect(cardText).not.toContain('Plaćanje')
  expect(cardText).not.toContain('Kartica')
  const invoiceText = await mailed(extraInvoice)
  expect(invoiceText).toContain('Putnici: 4')
  expect(invoiceText).not.toContain('Cijena')
  expect(invoiceText).not.toContain('Plaćanje')
  expect(invoiceText).not.toContain('Račun')
})

it('emails a changed work order with the cash price, and a rejected send leaves the Vehicle', async () => {
  const world = await office('hasg-chg-mail')
  await updateUserLocale(world.dispatcher, 'en')
  const address = 'ana-change@example.test'
  const guestName = 'Gost Promjena'
  const driver = await createDriver(world.dispatcher, {
    ...driverBody,
    name: 'Ana Change',
    phone: '+385911110181',
    email: address,
  })
  const kept = await createVehicle(world.dispatcher, { ...vehicleBody('ZG9181AA'), description: 'Stari kombi' })
  const next = await createVehicle(world.dispatcher, { ...vehicleBody('ZG9181BB'), description: 'Novi kombi' })
  const recorded = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(0, '00:30')),
    guestName,
    price: 42.5,
    payment: 'cash',
  })
  await assignRide(world.dispatcher, { rideId: recorded.ride.id, driverId: driver.id, vehicleId: kept.id })
  const sent: Array<{ to: string, subject: string, text: string }> = []
  const changed = await changeVehicle(world.dispatcher, {
    rideId: recorded.ride.id,
    vehicleId: next.id,
  }, {
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder(mail) {
        sent.push(mail)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(changed.ride).toMatchObject({ state: 'assigned', driverId: driver.id, vehicleId: next.id })
  expect(changed.workOrders).toEqual([{ driverId: driver.id, outcome: 'sent' }])
  expect(JSON.stringify(changed)).not.toContain(address)
  expect(sent).toHaveLength(1)
  expect(sent[0]?.to).toBe(address)
  expect(sent[0]?.subject).toBe(`Promijenjeno · ${midnightDeparture} · Zračna luka Izmišljena`)
  expect(sent[0]?.text.startsWith('Promijenjeno\n')).toBe(true)
  expect(sent[0]?.text).toContain('Vozilo: Novi kombi')
  expect(sent[0]?.text).toContain('Registracija: ZG9181BB')
  expect(sent[0]?.text).not.toContain('ZG9181AA')
  expect(sent[0]?.text).toContain('Cijena: 42,50')
  expect(sent[0]?.text).toContain('Plaćanje: Gotovina')
  const audits = await changeAudits(world.tenantId)
  expect(audits.map(row => row.action)).toEqual(['ride.vehicle_changed'])
  expect(JSON.stringify(audits)).not.toContain(address)
  expect(JSON.stringify(audits)).not.toContain('email')

  const logs = captureLogs()
  const failed = await changeVehicle(world.dispatcher, {
    rideId: recorded.ride.id,
    vehicleId: kept.id,
  }, {
    logger: logs.logger,
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder() {
        throw new Error(`rejected ${address} ${guestName}`)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(failed.workOrders).toEqual([{ driverId: driver.id, outcome: 'failed' }])
  expect(await rideRow(recorded.ride.id)).toMatchObject({ vehicle_id: kept.id, driver_id: driver.id, state: 'assigned' })
  expect(await changeAudits(world.tenantId)).toHaveLength(2)
  const line = JSON.stringify(logs.lines()[0])
  expect(line).toContain(recorded.ride.id)
  expect(line).toContain(driver.id)
  expect(line).not.toContain(address)
  expect(line).not.toContain(guestName)
})

it('reports each Driver on a reassign, and a clear states no price even when the send fails', async () => {
  const world = await office('hasg-move-mail')
  const nextAddress = 'iva-next@example.test'
  const previousAddress = 'ana-prev@example.test'
  const guestName = 'Gost Prebacivanje'
  const previous = await createDriver(world.dispatcher, {
    ...driverBody,
    name: 'Ana Prev',
    phone: '+385911110182',
    email: previousAddress,
  })
  const next = await createDriver(world.dispatcher, {
    ...driverBody,
    name: 'Iva Next',
    phone: '+385911110183',
    email: nextAddress,
  })
  const blank = await createDriver(world.dispatcher, {
    ...driverBody,
    name: 'Marko Blank',
    phone: '+385911110184',
  })
  const oldVehicle = await createVehicle(world.dispatcher, { ...vehicleBody('ZG9182AA'), description: 'Stari kombi' })
  const newVehicle = await createVehicle(world.dispatcher, { ...vehicleBody('ZG9182BB'), description: 'Novi kombi' })
  const recorded = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(0, '00:30')),
    guestName,
    price: 42.5,
    payment: 'cash',
  })
  await assignRide(world.dispatcher, { rideId: recorded.ride.id, driverId: previous.id, vehicleId: oldVehicle.id })
  const logs = captureLogs()
  const sent: Array<{ to: string, subject: string, text: string }> = []
  const moved = await reassignRide(world.dispatcher, {
    rideId: recorded.ride.id,
    driverId: next.id,
    vehicleId: newVehicle.id,
  }, {
    logger: logs.logger,
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder(mail) {
        sent.push(mail)
        if (mail.to === previousAddress)
          throw new Error(`rejected ${previousAddress} ${guestName}`)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(moved.ride).toMatchObject({ state: 'assigned', driverId: next.id, vehicleId: newVehicle.id })
  expect(moved.workOrders).toEqual([
    { driverId: next.id, outcome: 'sent' },
    { driverId: previous.id, outcome: 'failed' },
  ])
  expect(JSON.stringify(moved)).not.toContain(nextAddress)
  expect(JSON.stringify(moved)).not.toContain(previousAddress)
  expect(sent.map(mail => mail.to)).toEqual([nextAddress, previousAddress])
  expect(sent[0]?.subject.startsWith('Dodijeljeno ·')).toBe(true)
  expect(sent[0]?.text).toContain('Cijena: 42,50')
  expect(sent[0]?.text).toContain('Plaćanje: Gotovina')
  expect(sent[0]?.text).toContain('Registracija: ZG9182BB')
  expect(sent[1]?.text.startsWith('Više nije vaše\n')).toBe(true)
  expect(sent[1]?.text).toContain('Registracija: ZG9182AA')
  expect(sent[1]?.text).not.toContain('Cijena')
  expect(sent[1]?.text).not.toContain('42,50')
  expect(sent[1]?.text).not.toContain('Plaćanje')
  expect(await rideRow(recorded.ride.id)).toMatchObject({ driver_id: next.id, vehicle_id: newVehicle.id, state: 'assigned' })
  const audits = await changeAudits(world.tenantId)
  expect(audits.map(row => row.action)).toEqual(['ride.reassigned'])
  expect(JSON.stringify(audits)).not.toContain(nextAddress)
  expect(JSON.stringify(audits[0]?.data)).not.toContain(previous.id)

  const card = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(1, '00:30')),
    guestName: 'Gost Kartica',
    price: 88,
    payment: 'card',
  })
  await assignRide(world.dispatcher, { rideId: card.ride.id, driverId: next.id, vehicleId: newVehicle.id })
  const cardSent: Array<{ to: string, text: string }> = []
  const cardMoved = await reassignRide(world.dispatcher, {
    rideId: card.ride.id,
    driverId: blank.id,
    vehicleId: oldVehicle.id,
  }, {
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder(mail) {
        cardSent.push(mail)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(cardMoved.workOrders).toEqual([
    { driverId: blank.id, outcome: 'no_email' },
    { driverId: next.id, outcome: 'sent' },
  ])
  expect(cardSent).toHaveLength(1)
  expect(cardSent[0]?.to).toBe(nextAddress)
  expect(cardSent[0]?.text.startsWith('Više nije vaše\n')).toBe(true)
  expect(cardSent[0]?.text).not.toContain('88')
  expect(cardSent[0]?.text).not.toContain('Gotovina')
  expect(cardSent[0]?.text).not.toContain('Plaćanje')

  const cleared = await clearRide(world.dispatcher, card.ride.id, {}, {
    logger: logs.logger,
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder() {
        throw new Error(`rejected ${previousAddress} ${guestName}`)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(cleared.ride).toMatchObject({ state: 'unassigned', driverId: null, vehicleId: null })
  expect(cleared.workOrders).toEqual([{ driverId: blank.id, outcome: 'no_email' }])
  expect(await rideRow(card.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, vehicle_id: null })

  const cashClear = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(2, '00:30')),
    guestName,
    price: 42.5,
    payment: 'cash',
  })
  await assignRide(world.dispatcher, { rideId: cashClear.ride.id, driverId: previous.id, vehicleId: oldVehicle.id })
  const clearedMail: Array<{ to: string, text: string }> = []
  const lost = await clearRide(world.dispatcher, cashClear.ride.id, {}, {
    logger: logs.logger,
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder(mail) {
        clearedMail.push(mail)
        throw new Error(`rejected ${previousAddress} ${guestName}`)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(lost.workOrders).toEqual([{ driverId: previous.id, outcome: 'failed' }])
  expect(lost.ride.state).toBe('unassigned')
  expect(clearedMail[0]?.text.startsWith('Više nije vaše\n')).toBe(true)
  expect(clearedMail[0]?.text).toContain('Registracija: ZG9182AA')
  expect(clearedMail[0]?.text).not.toContain('Cijena')
  expect(clearedMail[0]?.text).not.toContain('42,50')
  expect(await rideRow(cashClear.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null })
  expect((await changeAudits(world.tenantId)).map(row => row.action)).toEqual(['ride.reassigned', 'ride.reassigned', 'ride.cleared', 'ride.cleared'])
  const failure = JSON.stringify(logs.lines())
  expect(failure).not.toContain(previousAddress)
  expect(failure).not.toContain(guestName)
})

it('refuses another Tenant\'s Driver or Vehicle, and that Tenant cannot read or change the Ride', async () => {
  const firmA = await office('hasg-cross-a')
  const firmB = await office('hasg-cross-b')
  const driverA = await createDriver(firmA.dispatcher, driverBody)
  const vehicleA = await createVehicle(firmA.dispatcher, vehicleBody('ZG2001AA'))
  const driverB = await createDriver(firmB.dispatcher, { ...driverBody, phone: '+385911110088' })
  const vehicleB = await createVehicle(firmB.dispatcher, vehicleBody('ST2001AA'))
  const rideA = await createTransfer(firmA.dispatcher, transferBody(firmA, new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString()))
  const rideB = await createTransfer(firmB.dispatcher, transferBody(firmB, new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString()))

  const foreignDriver = await call('POST', `/api/rides/${rideB.ride.id}/assign`, firmB.dispatcher, {
    driverId: driverA.id,
    vehicleId: vehicleB.id,
  })
  expect(foreignDriver.status).toBe(404)
  expect(await foreignDriver.text()).not.toContain(phone)

  const foreignVehicle = await call('POST', `/api/rides/${rideB.ride.id}/assign`, firmB.dispatcher, {
    driverId: driverB.id,
    vehicleId: vehicleA.id,
  })
  expect(foreignVehicle.status).toBe(404)
  expect(await rideRow(rideB.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, vehicle_id: null })
  expect(await assignmentAudits(firmB.tenantId)).toEqual([])

  const read = await call('GET', `/api/rides/${rideA.ride.id}/roster-vehicle?driverId=${driverB.id}`, firmB.dispatcher)
  expect(read.status).toBe(404)
  const ownRideForeignDriver = await call('GET', `/api/rides/${rideA.ride.id}/roster-vehicle?driverId=${driverB.id}`, firmA.dispatcher)
  expect(ownRideForeignDriver.status).toBe(404)
  expect(await ownRideForeignDriver.text()).not.toContain('+385911110088')
  expect(await rideRow(rideA.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null })
  const change = await call('POST', `/api/rides/${rideA.ride.id}/assign`, firmB.dispatcher, {
    driverId: driverB.id,
    vehicleId: vehicleB.id,
  })
  expect(change.status).toBe(404)
  expect(await rideRow(rideA.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null })

  const seen = await withAppTenant(firmB.tenantId, async (client) => {
    const rows = await client.query('select id from app.rides where id = $1', [rideA.ride.id])
    const updated = await client.query('update app.rides set state = \'cancelled\' where id = $1', [rideA.ride.id])
    return { rows: rows.rowCount, updated: updated.rowCount }
  })
  expect(seen).toEqual({ rows: 0, updated: 0 })

  await expect(withAppTenant(firmB.tenantId, client => client.query(
    `update app.rides
     set state = 'assigned', driver_id = $2, vehicle_id = $3, must_accept = false
     where id = $1`,
    [rideB.ride.id, driverA.id, vehicleB.id],
  ))).rejects.toMatchObject({ code: '23503', constraint: 'rides_driver_fk' })
  expect(await rideRow(rideB.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, vehicle_id: null })

  await expect(withAppTenant(firmB.tenantId, client => client.query(
    `update app.rides
     set state = 'assigned', driver_id = $2, vehicle_id = $3, must_accept = false
     where id = $1`,
    [rideB.ride.id, driverB.id, vehicleA.id],
  ))).rejects.toMatchObject({ code: '23503', constraint: 'rides_vehicle_fk' })
  expect(await rideRow(rideB.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, vehicle_id: null })

  await expect(withAppTenant(firmB.tenantId, client => client.query(
    `insert into app.roster (roster_date, driver_id, vehicle_id) values ('2026-10-06', $1, $2)`,
    [driverA.id, vehicleB.id],
  ))).rejects.toMatchObject({ code: '23503', constraint: 'roster_driver_fk' })

  await expect(withAppTenant(firmA.tenantId, client => client.query(
    `insert into app.roster (roster_date, driver_id, vehicle_id) values ('2026-10-06', $1, $2)`,
    [driverA.id, vehicleB.id],
  ))).rejects.toMatchObject({ code: '23503', constraint: 'roster_vehicle_fk' })

  const sameTenant = await withAppTenant(firmB.tenantId, async (client) => {
    return client.query(
      `update app.rides
       set state = 'assigned', driver_id = $2, vehicle_id = $3, must_accept = true
       where id = $1 and state = 'unassigned'
       returning state`,
      [rideB.ride.id, driverB.id, vehicleB.id],
    )
  })
  expect(sameTenant.rows).toEqual([{ state: 'assigned' }])
})

it('refuses an archived Driver with no transition and no audit row, and still accepts another Driver', async () => {
  const world = await office('hasg-drvarch')
  const archived = await createDriver(world.dispatcher, driverBody)
  const other = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911110301' })
  await updateDriver(world.admin, other.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG3010AA'))
  await archiveDriver(world.dispatcher, archived.id)
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()))

  const refused = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: archived.id,
    vehicleId: vehicle.id,
  })
  expect(refused.status).toBe(409)
  expect(await refused.text()).toContain('ride_driver_archived')
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })
  expect(await assignmentAudits(world.tenantId)).toEqual([])

  const assigned = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: other.id,
    vehicleId: vehicle.id,
  })
  expect(assigned.status).toBe(200)
  expect(await assigned.json()).toMatchObject({ ride: { driverId: other.id, state: 'assigned' } })

  await archiveDriver(world.dispatcher, other.id)
  const home = await readOfficeHome(world.dispatcher, new Date())
  expect(home.waitingOnAcceptance.find(row => row.guestName === guest)?.driverName).toBe(driverBody.name)
})

it('refuses an archived Vehicle with no transition and no audit row, and still accepts another Vehicle', async () => {
  const world = await office('hasg-arch')
  const driver = await createDriver(world.dispatcher, driverBody)
  const archived = await createVehicle(world.dispatcher, vehicleBody('ZG3001AA'))
  const other = await createVehicle(world.dispatcher, vehicleBody('ZG3002AA'))
  await archiveVehicle(world.dispatcher, archived.id)
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()))

  const refused = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: archived.id,
  })
  expect(refused.status).toBe(409)
  expect(await refused.text()).toContain('ride_vehicle_archived')
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })
  expect(await assignmentAudits(world.tenantId)).toEqual([])

  const assigned = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: other.id,
  })
  expect(assigned.status).toBe(200)
  expect(await assigned.json()).toMatchObject({ ride: { vehicleId: other.id, state: 'assigned' } })
})

it('pre-fills the roster Vehicle for the pickup local day, skips an archived one, and a roster change does not rewrite the Ride', async () => {
  const world = await office('hasg-prefill')
  const driver = await createDriver(world.dispatcher, driverBody)
  const beforeVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG4001AA'))
  const afterVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG4002AA'))
  const otherVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG4003AA'))
  const boundary = zagrebMidnightBoundary()
  const beforePickup = boundary.beforePickup
  const afterPickup = boundary.afterPickup
  const beforeDay = calendarDateInTimeZone('Europe/Zagreb', new Date(beforePickup))
  const afterDay = calendarDateInTimeZone('Europe/Zagreb', new Date(afterPickup))
  expect(beforeDay).toBe(boundary.previous)
  expect(afterDay).toBe(boundary.day)

  await setRosterDay(world.dispatcher, { rosterDate: beforeDay, driverId: driver.id, vehicleId: beforeVehicle.id })
  await setRosterDay(world.dispatcher, { rosterDate: afterDay, driverId: driver.id, vehicleId: afterVehicle.id })
  await archiveVehicle(world.dispatcher, afterVehicle.id)

  const beforeRide = await createTransfer(world.dispatcher, transferBody(world, beforePickup))
  const afterRide = await createTransfer(world.dispatcher, transferBody(world, afterPickup))

  const beforeFill = await call('GET', `/api/rides/${beforeRide.ride.id}/roster-vehicle?driverId=${driver.id}`, world.dispatcher)
  expect(beforeFill.status).toBe(200)
  expect(await beforeFill.json()).toEqual({ vehicleId: beforeVehicle.id })

  const afterFill = await call('GET', `/api/rides/${afterRide.ride.id}/roster-vehicle?driverId=${driver.id}`, world.dispatcher)
  expect(afterFill.status).toBe(200)
  expect(await afterFill.json()).toEqual({ vehicleId: null })
  expect(await rideRow(afterRide.ride.id)).toMatchObject({ state: 'unassigned', vehicle_id: null })

  const assigned = await call('POST', `/api/rides/${beforeRide.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: otherVehicle.id,
  })
  expect(assigned.status).toBe(200)
  expect(await assigned.json()).toMatchObject({ ride: { vehicleId: otherVehicle.id } })

  await setRosterDay(world.dispatcher, { rosterDate: beforeDay, driverId: driver.id, vehicleId: beforeVehicle.id })
  const replacement = await createVehicle(world.dispatcher, vehicleBody('ZG4004AA'))
  await setRosterDay(world.dispatcher, { rosterDate: beforeDay, driverId: driver.id, vehicleId: replacement.id })
  expect(await rideRow(beforeRide.ride.id)).toMatchObject({
    state: 'assigned',
    vehicle_id: otherVehicle.id,
    driver_id: driver.id,
  })
})

it('lets exactly one of two concurrent assigns win', async () => {
  const world = await office('hasg-race')
  const driver = await createDriver(world.dispatcher, driverBody)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG5001AA'))
  const other = await createVehicle(world.dispatcher, vehicleBody('ZG5002AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()))
  const body = { driverId: driver.id, vehicleId: vehicle.id }
  const otherBody = { driverId: driver.id, vehicleId: other.id }

  const [first, second] = await Promise.all([
    call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, body),
    call('POST', `/api/rides/${recorded.ride.id}/assign`, world.admin, otherBody),
  ])
  const statuses = [first.status, second.status].sort()
  expect(statuses).toEqual([200, 409])
  const winner = first.status === 200 ? await first.json() : await second.json()
  expect(winner).toMatchObject({ ride: { state: 'assigned', driverId: driver.id } })
  expect([vehicle.id, other.id]).toContain(winner.ride.vehicleId)
  const row = await rideRow(recorded.ride.id)
  expect(row).toMatchObject({ state: 'assigned', driver_id: driver.id, vehicle_id: winner.ride.vehicleId })
  const audits = await assignmentAudits(world.tenantId)
  expect(audits).toHaveLength(1)
  expect(audits[0]?.data.rideId).toBe(recorded.ride.id)
})

it('refuses a malformed driver or vehicle id, and a Ride that is not unassigned', async () => {
  const world = await office('hasg-shape')
  const driver = await createDriver(world.dispatcher, driverBody)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG7001AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString()))
  const path = `/api/rides/${recorded.ride.id}/assign`

  const badDriver = await call('POST', path, world.dispatcher, { driverId: 'not-a-driver', vehicleId: vehicle.id })
  expect(badDriver.status).toBe(400)
  expect(await badDriver.text()).not.toContain(phone)

  const badVehicle = await call('POST', path, world.dispatcher, { driverId: driver.id, vehicleId: 'not-a-vehicle' })
  expect(badVehicle.status).toBe(400)
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })
  expect(await assignmentAudits(world.tenantId)).toEqual([])

  // `cancelled` is a stored state this slice does not write. The check allows it with an open pair.
  const moved = await withAppTenant(world.tenantId, client => client.query(
    `update app.rides set state = 'cancelled' where id = $1 and state = 'unassigned'`,
    [recorded.ride.id],
  ))
  expect(moved.rowCount).toBe(1)
  const refused = await call('POST', path, world.dispatcher, { driverId: driver.id, vehicleId: vehicle.id })
  expect(refused.status).toBe(409)
  expect(await refused.text()).toContain('ride_not_unassigned')
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'cancelled',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })
  expect(await assignmentAudits(world.tenantId)).toEqual([])
})

it('refuses an assigned Ride that is missing a Driver, a Vehicle, or the must-accept copy', async () => {
  const world = await office('hasg-pair')
  const driver = await createDriver(world.dispatcher, driverBody)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG7002AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString()))

  await expect(withAppTenant(world.tenantId, client => client.query(
    `update app.rides
     set state = 'assigned', driver_id = null, vehicle_id = $2, must_accept = false
     where id = $1`,
    [recorded.ride.id, vehicle.id],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'rides_assigned_pair' })

  await expect(withAppTenant(world.tenantId, client => client.query(
    `update app.rides
     set state = 'assigned', driver_id = $2, vehicle_id = null, must_accept = false
     where id = $1`,
    [recorded.ride.id, driver.id],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'rides_assigned_pair' })

  await expect(withAppTenant(world.tenantId, client => client.query(
    `update app.rides
     set state = 'assigned', driver_id = $2, vehicle_id = $3, must_accept = null
     where id = $1`,
    [recorded.ride.id, driver.id, vehicle.id],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'rides_assigned_pair' })

  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })
})

it('stores an accepted Ride only with a Driver, a Vehicle, and must-accept true', async () => {
  const world = await office('hasg-acc')
  const driver = await createDriver(world.dispatcher, driverBody)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG7003AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 10 * 60 * 60 * 1000).toISOString()))

  await expect(withAppTenant(world.tenantId, client => client.query(
    `update app.rides
     set state = 'accepted', driver_id = null, vehicle_id = $2, must_accept = true
     where id = $1`,
    [recorded.ride.id, vehicle.id],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'rides_accepted_pair' })

  await expect(withAppTenant(world.tenantId, client => client.query(
    `update app.rides
     set state = 'accepted', driver_id = $2, vehicle_id = null, must_accept = true
     where id = $1`,
    [recorded.ride.id, driver.id],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'rides_accepted_pair' })

  await expect(withAppTenant(world.tenantId, client => client.query(
    `update app.rides
     set state = 'accepted', driver_id = $2, vehicle_id = $3, must_accept = false
     where id = $1`,
    [recorded.ride.id, driver.id, vehicle.id],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'rides_accepted_pair' })

  await expect(withAppTenant(world.tenantId, client => client.query(
    `update app.rides
     set state = 'accepted', driver_id = $2, vehicle_id = $3, must_accept = null
     where id = $1`,
    [recorded.ride.id, driver.id, vehicle.id],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'rides_accepted_pair' })

  const stored = await withAppTenant(world.tenantId, client => client.query(
    `update app.rides
     set state = 'accepted', driver_id = $2, vehicle_id = $3, must_accept = true
     where id = $1`,
    [recorded.ride.id, driver.id, vehicle.id],
  ))
  expect(stored.rowCount).toBe(1)
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'accepted',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
})

/**
 * Poll until another backend of this role is waiting on a share lock of `table`.
 * The holder stays open until this returns, so the assign result is the one
 * taken after that lock. A plain select would finish without waiting.
 */
async function waitForShareLock(table: 'app.drivers' | 'app.vehicles'): Promise<void> {
  const watcher = await appPool.connect()
  const deadline = Date.now() + 8_000
  try {
    while (Date.now() < deadline) {
      const waiting = await watcher.query(
        `select pid
         from pg_stat_activity
         where pid <> pg_backend_pid()
           and wait_event_type = 'Lock'
           and query ilike '%for share%'
           and query ilike $1`,
        [`%${table}%`],
      )
      if ((waiting.rowCount ?? 0) > 0)
        return
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    throw new Error(`assign did not wait on ${table} for share`)
  }
  finally {
    watcher.release()
  }
}

it('blocks on an open vehicle archive and then refuses the archived Vehicle', async () => {
  const world = await office('hasg-vlock')
  const driver = await createDriver(world.dispatcher, driverBody)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG6001AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString()))
  const holder = await appPool.connect()
  let pending: Promise<Response> | undefined
  try {
    await holder.query('begin')
    await holder.query('select set_config(\'app.tenant_id\', $1, true)', [world.tenantId])
    // The row lock archive takes, then the archive write, left uncommitted.
    const locked = await holder.query('select id from app.vehicles where id = $1 for update', [vehicle.id])
    expect(locked.rowCount).toBe(1)
    const archived = await holder.query('update app.vehicles set archived_at = now() where id = $1', [vehicle.id])
    expect(archived.rowCount).toBe(1)

    pending = call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: driver.id,
      vehicleId: vehicle.id,
    })
    await waitForShareLock('app.vehicles')
    await holder.query('commit')

    const response = await pending
    expect(response.status).toBe(409)
    expect(await response.text()).toContain('ride_vehicle_archived')
    expect(await rideRow(recorded.ride.id)).toEqual({
      state: 'unassigned',
      driver_id: null,
      vehicle_id: null,
      must_accept: null,
    })
    expect(await assignmentAudits(world.tenantId)).toEqual([])
  }
  finally {
    await holder.query('rollback').catch(() => {})
    holder.release()
    await pending?.catch(() => {})
  }
})

it('blocks on an open must-accept correction and copies the committed value', async () => {
  const world = await office('hasg-dlock')
  const driver = await createDriver(world.dispatcher, driverBody)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG6002AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString()))
  const holder = await appPool.connect()
  let pending: Promise<Response> | undefined
  try {
    await holder.query('begin')
    await holder.query('select set_config(\'app.tenant_id\', $1, true)', [world.tenantId])
    // The row lock a must-accept correction takes, then the new flag, left uncommitted.
    const locked = await holder.query('select id from app.drivers where id = $1 for update', [driver.id])
    expect(locked.rowCount).toBe(1)
    const corrected = await holder.query('update app.drivers set must_accept = true where id = $1', [driver.id])
    expect(corrected.rowCount).toBe(1)

    pending = call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: driver.id,
      vehicleId: vehicle.id,
    })
    await waitForShareLock('app.drivers')
    await holder.query('commit')

    const response = await pending
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ride: { mustAccept: true, state: 'assigned' } })
    expect(await rideRow(recorded.ride.id)).toMatchObject({ must_accept: true, state: 'assigned' })
  }
  finally {
    await holder.query('rollback').catch(() => {})
    holder.release()
    await pending?.catch(() => {})
  }
})

it('assigns when the Driver licences and the Vehicle expiry dates are already past', async () => {
  const world = await office('hasg-expired')
  // A calendar day, not a pickup instant. Yesterday in the Tenant zone stays in the past.
  const expiredOn = addCalendarDays(calendarDateInTimeZone('Europe/Zagreb', new Date()), -1)
  const driver = await createDriver(world.dispatcher, {
    ...driverBody,
    phone: '+385911110077',
    drivingLicenceExpiresOn: expiredOn,
    transportLicenceExpiresOn: expiredOn,
  })
  const vehicle = await createVehicle(world.dispatcher, {
    ...vehicleBody('ZG8001AA'),
    registrationExpiresOn: expiredOn,
    technicalInspectionExpiresOn: expiredOn,
    insuranceExpiresOn: expiredOn,
  })
  expect(driver).toMatchObject({
    drivingLicenceExpiresOn: expiredOn,
    transportLicenceExpiresOn: expiredOn,
    memberUserId: null,
  })
  expect(vehicle).toMatchObject({
    registrationExpiresOn: expiredOn,
    technicalInspectionExpiresOn: expiredOn,
    insuranceExpiresOn: expiredOn,
  })
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 10 * 60 * 60 * 1000).toISOString()))

  const assigned = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })
  expect(assigned.status).toBe(200)
  expect(await assigned.json()).toMatchObject({
    ride: {
      id: recorded.ride.id,
      state: 'assigned',
      driverId: driver.id,
      vehicleId: vehicle.id,
    },
    workOrders: [{ driverId: driver.id, outcome: 'no_email' }],
    relocationWarnings: [],
  })
  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
  })
})

it('assigns a Driver with no linked account and copies must-accept', async () => {
  const world = await office('hasg-nolink')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911110066' })
  expect(driver.memberUserId).toBeNull()
  const corrected = await updateDriver(world.admin, driver.id, { mustAccept: true })
  expect(corrected).toMatchObject({ memberUserId: null, mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8002AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 11 * 60 * 60 * 1000).toISOString()))

  const assigned = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })
  expect(assigned.status).toBe(200)
  expect(await assigned.json()).toEqual({
    ride: {
      id: recorded.ride.id,
      transferId: recorded.transfer.id,
      state: 'assigned',
      driverId: driver.id,
      vehicleId: vehicle.id,
      mustAccept: true,
    },
    workOrders: [{ driverId: driver.id, outcome: 'no_email' }],
    relocationWarnings: [],
  })
  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  const linked = await ownerPool.query<{ member_user_id: string | null }>(
    'select member_user_id from app.drivers where id = $1',
    [driver.id],
  )
  expect(linked.rows).toEqual([{ member_user_id: null }])
})

async function acceptanceAudits(tenantId: string) {
  const result = await ownerPool.query<{
    actor_user_id: string
    subject_user_id: string | null
    data: { rideId?: string, driverId?: string, fields?: string[] }
  }>(
    `select actor_user_id, subject_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text = 'ride.accepted'
     order by occurred_at, id`,
    [tenantId],
  )
  return result.rows
}

async function linkedDriver(
  world: Awaited<ReturnType<typeof office>>,
  email: string,
  name: string,
  phoneNumber: string,
) {
  const userId = await addMember(world.tenantId, email, name, 'driver')
  const session = await signIn(email)
  const driver = await createDriver(world.dispatcher, {
    ...driverBody,
    name,
    phone: phoneNumber,
    memberUserId: userId,
  })
  return { userId, session, driver }
}

it('refuses an accept body that has a key before a session opens', async () => {
  const world = await office('hasg-acc-body')
  const linked = await linkedDriver(world, 'hasg-acc-body-driver@example.test', 'Drago Driver', phone)
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8101AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 11 * 60 * 60 * 1000).toISOString()))
  const assigned = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })
  expect(assigned.status).toBe(200)
  const before = await acceptanceAudits(world.tenantId)

  const keyed = await call('POST', `/api/rides/${recorded.ride.id}/accept`, undefined, { note: phone })
  expect(keyed.status).toBe(400)
  expect(await keyed.text()).not.toContain(phone)

  const keyedSession = await call('POST', `/api/rides/${recorded.ride.id}/accept`, linked.session, { driverId: linked.driver.id })
  expect(keyedSession.status).toBe(400)
  expect(await keyedSession.text()).not.toContain(phone)

  expect((await call('POST', '/api/rides/not-a-ride/accept', linked.session, {})).status).toBe(400)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/accept`, undefined, {})).status).toBe(401)

  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  expect(await acceptanceAudits(world.tenantId)).toEqual(before)
})

it('lets the linked Driver accept, and refuses a dispatcher, an admin, and a second accept', async () => {
  const world = await office('hasg-acc-ok')
  const linked = await linkedDriver(world, 'hasg-acc-ok-driver@example.test', 'Drago Driver', phone)
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8102AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const path = `/api/rides/${recorded.ride.id}/accept`

  const dispatcher = await call('POST', path, world.dispatcher, {})
  expect(dispatcher.status).toBe(403)
  const admin = await call('POST', path, world.admin, {})
  expect(admin.status).toBe(403)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'assigned', must_accept: true })
  expect(await acceptanceAudits(world.tenantId)).toEqual([])

  const accepted = await call('POST', path, linked.session, {})
  expect(accepted.status).toBe(200)
  expect(await accepted.json()).toEqual({
    id: recorded.ride.id,
    transferId: recorded.transfer.id,
    state: 'accepted',
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
    mustAccept: true,
  })
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'accepted',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  const audits = await acceptanceAudits(world.tenantId)
  expect(audits).toEqual([{
    actor_user_id: linked.userId,
    subject_user_id: null,
    data: {
      rideId: recorded.ride.id,
      driverId: linked.driver.id,
      fields: ['state'],
    },
  }])
  expect(JSON.stringify(audits[0]?.data)).not.toContain(phone)
  expect(JSON.stringify(audits[0]?.data)).not.toContain(guest)
  expect(JSON.stringify(audits[0]?.data)).not.toContain('ZG8102AA')

  const again = await call('POST', path, linked.session, {})
  expect(again.status).toBe(409)
  expect(await again.text()).toContain('ride_not_acceptable')
  expect(await acceptanceAudits(world.tenantId)).toHaveLength(1)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'accepted', driver_id: linked.driver.id })
})

it('refuses acceptance when the copied flag is off, when the Ride is not theirs, and from every other state', async () => {
  const world = await office('hasg-acc-state')
  const linked = await linkedDriver(world, 'hasg-acc-state-driver@example.test', 'Drago Driver', phone)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8103AA'))
  const pickup = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()

  const flaggedOff = await createTransfer(world.dispatcher, transferBody(world, pickup(13)))
  expect((await call('POST', `/api/rides/${flaggedOff.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const off = await call('POST', `/api/rides/${flaggedOff.ride.id}/accept`, linked.session, {})
  expect(off.status).toBe(409)
  expect(await off.text()).toContain('ride_not_acceptable')
  expect(await rideRow(flaggedOff.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })

  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const stillOff = await call('POST', `/api/rides/${flaggedOff.ride.id}/accept`, linked.session, {})
  expect(stillOff.status).toBe(409)
  expect(await rideRow(flaggedOff.ride.id)).toMatchObject({ state: 'assigned', must_accept: false })

  const open = await createTransfer(world.dispatcher, transferBody(world, pickup(14)))
  const unassigned = await call('POST', `/api/rides/${open.ride.id}/accept`, linked.session, {})
  expect(unassigned.status).toBe(404)
  const unassignedBody = await unassigned.text()
  expect(unassignedBody).not.toContain('ride_not_acceptable')
  expect(unassignedBody).not.toContain(guest)
  expect(await rideRow(open.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, must_accept: null })

  for (const [index, state] of (['done', 'no-show', 'cancelled', 'accepted'] as const).entries()) {
    const recorded = await createTransfer(world.dispatcher, transferBody(world, pickup(15 + index)))
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: linked.driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
    const moved = await withAppTenant(world.tenantId, client => client.query(
      `update app.rides set state = $2 where id = $1 and state = 'assigned'`,
      [recorded.ride.id, state],
    ))
    expect(moved.rowCount).toBe(1)
    const refused = await call('POST', `/api/rides/${recorded.ride.id}/accept`, linked.session, {})
    expect(refused.status).toBe(409)
    expect(await refused.text()).toContain('ride_not_acceptable')
    expect(await rideRow(recorded.ride.id)).toMatchObject({
      state,
      driver_id: linked.driver.id,
      vehicle_id: vehicle.id,
      must_accept: true,
    })
  }

  expect(await acceptanceAudits(world.tenantId)).toEqual([])
})

it('refuses another Driver, a Driver with no link, and another Tenant', async () => {
  const world = await office('hasg-acc-own')
  const otherFirm = await office('hasg-acc-own-b')
  const owner = await linkedDriver(world, 'hasg-acc-own-driver@example.test', 'Drago Driver', phone)
  const other = await linkedDriver(world, 'hasg-acc-own-other@example.test', 'Neda Neno', '+385911110077')
  const foreign = await linkedDriver(otherFirm, 'hasg-acc-own-b-driver@example.test', 'Boris Borić', '+385911110066')
  await updateDriver(world.admin, owner.driver.id, { mustAccept: true })
  await addMember(world.tenantId, 'hasg-acc-own-none@example.test', 'Lara Linkless', 'driver')
  const unlinked = await signIn('hasg-acc-own-none@example.test')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8104AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: owner.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const path = `/api/rides/${recorded.ride.id}/accept`

  const otherDriver = await call('POST', path, other.session, {})
  expect(otherDriver.status).toBe(404)
  expect(await otherDriver.text()).not.toContain(phone)

  const noLink = await call('POST', path, unlinked, {})
  expect(noLink.status).toBe(404)

  const foreignRide = await call('POST', path, foreign.session, {})
  expect(foreignRide.status).toBe(404)
  expect(await foreignRide.text()).not.toContain(phone)

  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: owner.driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  expect(await acceptanceAudits(world.tenantId)).toEqual([])
  expect(await acceptanceAudits(otherFirm.tenantId)).toEqual([])
})

it('answers 404 when the Driver accepts a Ride that was cleared or reassigned, and writes nothing', async () => {
  const world = await office('hasg-acc-lost')
  const linked = await linkedDriver(world, 'hasg-acc-lost-driver@example.test', 'Drago Driver', phone)
  const other = await linkedDriver(world, 'hasg-acc-lost-other@example.test', 'Neda Neno', '+385911110077')
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  await updateDriver(world.admin, other.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8106AA'))
  const pickup = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()

  const cleared = await createTransfer(world.dispatcher, transferBody(world, pickup(34)))
  expect((await call('POST', `/api/rides/${cleared.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${cleared.ride.id}/clear`, world.dispatcher, {})).status).toBe(200)
  const afterClear = await call('POST', `/api/rides/${cleared.ride.id}/accept`, linked.session, {})
  expect(afterClear.status).toBe(404)
  const clearedBody = await afterClear.text()
  expect(clearedBody).not.toContain('ride_not_acceptable')
  expect(clearedBody).not.toContain(phone)
  expect(clearedBody).not.toContain(guest)
  expect(await rideRow(cleared.ride.id)).toMatchObject({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })

  const moved = await createTransfer(world.dispatcher, transferBody(world, pickup(35)))
  expect((await call('POST', `/api/rides/${moved.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${moved.ride.id}/reassign`, world.dispatcher, {
    driverId: other.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const afterReassign = await call('POST', `/api/rides/${moved.ride.id}/accept`, linked.session, {})
  expect(afterReassign.status).toBe(404)
  const reassignedBody = await afterReassign.text()
  expect(reassignedBody).not.toContain(phone)
  expect(reassignedBody).not.toContain(guest)
  expect(await rideRow(moved.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: other.driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })

  expect(await acceptanceAudits(world.tenantId)).toEqual([])
})

it('lets exactly one of two concurrent accepts win', async () => {
  const world = await office('hasg-acc-race')
  const linked = await linkedDriver(world, 'hasg-acc-race-driver@example.test', 'Drago Driver', phone)
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8105AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 21 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)

  const [first, second] = await Promise.all([
    call('POST', `/api/rides/${recorded.ride.id}/accept`, linked.session, {}),
    call('POST', `/api/rides/${recorded.ride.id}/accept`, linked.session, {}),
  ])
  const statuses = [first.status, second.status].sort()
  expect(statuses).toEqual([200, 409])
  const winner = first.status === 200 ? first : second
  expect(await winner.json()).toEqual({
    id: recorded.ride.id,
    transferId: recorded.transfer.id,
    state: 'accepted',
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
    mustAccept: true,
  })
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'accepted',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  const audits = await acceptanceAudits(world.tenantId)
  expect(audits).toHaveLength(1)
  expect(audits[0]?.actor_user_id).toBe(linked.userId)
  expect(audits[0]?.data).toEqual({
    rideId: recorded.ride.id,
    driverId: linked.driver.id,
    fields: ['state'],
  })
})

async function phoneAcceptanceAudits(tenantId: string) {
  const result = await ownerPool.query<{
    actor_user_id: string
    subject_user_id: string | null
    data: { rideId?: string, driverId?: string, fields?: string[] }
  }>(
    `select actor_user_id, subject_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text = 'ride.accepted_by_phone'
     order by occurred_at, id`,
    [tenantId],
  )
  return result.rows
}

async function acceptanceRaceAudits(tenantId: string) {
  const result = await ownerPool.query<{
    action: string
    actor_user_id: string
    subject_user_id: string | null
    data: { rideId?: string, driverId?: string, fields?: string[] }
  }>(
    `select action::text as action, actor_user_id, subject_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text in ('ride.accepted', 'ride.accepted_by_phone')
     order by occurred_at, id`,
    [tenantId],
  )
  return result.rows
}

it('refuses an accept-by-phone body that does not name a Driver before a session opens', async () => {
  const world = await office('hasg-ph-body')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911110088' })
  await updateDriver(world.admin, driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8201AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 22 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const path = `/api/rides/${recorded.ride.id}/accept-by-phone`
  const before = await phoneAcceptanceAudits(world.tenantId)

  // The field is required. An empty body, a bad id, and any other key are 400.
  // These posts used to send an empty object. They now send the Driver id, except here.
  const keyed = await call('POST', path, undefined, { driverId: driver.id, note: phone })
  expect(keyed.status).toBe(400)
  expect(await keyed.text()).not.toContain(phone)

  const missing = await call('POST', path, world.dispatcher, {})
  expect(missing.status).toBe(400)

  const malformed = await call('POST', path, world.dispatcher, { driverId: 'not-a-driver' })
  expect(malformed.status).toBe(400)
  expect(await malformed.text()).not.toContain(phone)

  expect((await call('POST', '/api/rides/not-a-ride/accept-by-phone', world.dispatcher, { driverId: driver.id })).status).toBe(400)
  // A valid body with no session is 401, so the field was accepted before the session opened.
  expect((await call('POST', path, undefined, { driverId: driver.id })).status).toBe(401)

  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  expect(await phoneAcceptanceAudits(world.tenantId)).toEqual(before)
})

it('refuses phone acceptance in order and writes nothing on each refusal', async () => {
  const world = await office('hasg-ph-order')
  const otherFirm = await office('hasg-ph-order-b')
  const called = await createDriver(world.dispatcher, { ...driverBody, name: 'Ana Zvana', phone: '+385911115741' })
  const other = await createDriver(world.dispatcher, { ...driverBody, name: 'Ivo Drugi', phone: '+385911115742' })
  const plain = await createDriver(world.dispatcher, { ...driverBody, name: 'Tea Slobodna', phone: '+385911115743' })
  await updateDriver(world.admin, called.id, { mustAccept: true })
  await updateDriver(world.admin, other.id, { mustAccept: true })
  const driverMember = await addMember(world.tenantId, 'hasg-ph-order-driver@example.test', 'Drago Driver', 'driver')
  const driverSession = await signIn('hasg-ph-order-driver@example.test')
  expect(driverMember).toBeTruthy()
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG5741AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: called.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const path = `/api/rides/${recorded.ride.id}/accept-by-phone`

  async function unchangedRide(rideId: string, run: () => Promise<Response>): Promise<Response> {
    const beforeRide = await rideRow(rideId)
    const beforeVersion = await versionOf(rideId)
    const beforeAudit = await phoneAcceptanceAudits(world.tenantId)
    const beforeMail = await outboxRows(world.tenantId)
    const response = await run()
    expect(await rideRow(rideId)).toEqual(beforeRide)
    expect(await versionOf(rideId)).toEqual(beforeVersion)
    expect(await phoneAcceptanceAudits(world.tenantId)).toEqual(beforeAudit)
    expect(await outboxRows(world.tenantId)).toEqual(beforeMail)
    return response
  }

  async function unchanged(run: () => Promise<Response>): Promise<Response> {
    const response = await unchangedRide(recorded.ride.id, run)
    const text = await response.clone().text()
    expect(text).not.toContain('+385911115741')
    expect(text).not.toContain('Ana Zvana')
    return response
  }

  const extra = await unchanged(() => call('POST', path, undefined, { driverId: called.id, note: phone }))
  expect(extra.status).toBe(400)

  const signedOut = await unchanged(() => call('POST', path, undefined, { driverId: called.id }))
  expect(signedOut.status).toBe(401)

  const driverRole = await unchanged(() => call('POST', path, driverSession, { driverId: called.id }))
  expect(driverRole.status).toBe(403)

  const foreign = await unchanged(() => call('POST', path, otherFirm.dispatcher, { driverId: called.id }))
  expect(foreign.status).toBe(404)

  const missing = await unchanged(() => call('POST', `/api/rides/${crypto.randomUUID()}/accept-by-phone`, world.dispatcher, { driverId: called.id }))
  expect(missing.status).toBe(404)

  expect((await call('POST', `/api/rides/${recorded.ride.id}/reassign`, world.dispatcher, {
    driverId: other.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const changed = await unchanged(() => call('POST', path, world.dispatcher, { driverId: called.id }))
  expect(changed.status).toBe(409)
  expect(await changed.json()).toMatchObject({ data: { code: 'ride_driver_changed' } })
  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: other.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })

  const flaggedOff = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 42 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${flaggedOff.ride.id}/assign`, world.dispatcher, {
    driverId: plain.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const off = await unchangedRide(flaggedOff.ride.id, () => call('POST', `/api/rides/${flaggedOff.ride.id}/accept-by-phone`, world.dispatcher, { driverId: plain.id }))
  expect(off.status).toBe(409)
  const offBody = await off.json()
  expect(offBody).toMatchObject({ data: { code: 'ride_not_acceptable' } })
  expect(JSON.stringify(offBody)).not.toContain('ride_driver_changed')
  expect(await rideRow(flaggedOff.ride.id)).toMatchObject({ state: 'assigned', driver_id: plain.id, must_accept: false })

  const open = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString()))
  const unassigned = await unchangedRide(open.ride.id, () => call('POST', `/api/rides/${open.ride.id}/accept-by-phone`, world.admin, { driverId: called.id }))
  expect(unassigned.status).toBe(409)
  expect(await unassigned.json()).toMatchObject({ data: { code: 'ride_not_acceptable' } })
  expect(await rideRow(open.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null })

  const finished = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 54 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${finished.ride.id}/assign`, world.dispatcher, {
    driverId: called.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const moved = await withAppTenant(world.tenantId, client => client.query(
    `update app.rides set state = 'done' where id = $1 and state = 'assigned'`,
    [finished.ride.id],
  ))
  expect(moved.rowCount).toBe(1)
  const notAssigned = await unchangedRide(finished.ride.id, () => call('POST', `/api/rides/${finished.ride.id}/accept-by-phone`, world.dispatcher, { driverId: called.id }))
  expect(notAssigned.status).toBe(409)
  expect(await notAssigned.json()).toMatchObject({ data: { code: 'ride_not_acceptable' } })
  expect(await rideRow(finished.ride.id)).toMatchObject({ state: 'done', driver_id: called.id })
  expect(await phoneAcceptanceAudits(world.tenantId)).toEqual([])
})

it('accepts by phone for Driver A when the Ride returns to A, and refuses the Driver it no longer has', async () => {
  const world = await office('hasg-ph-return')
  const called = await createDriver(world.dispatcher, { ...driverBody, name: 'Ana Zvana', phone: '+385911115744' })
  const other = await createDriver(world.dispatcher, { ...driverBody, name: 'Ivo Drugi', phone: '+385911115745' })
  await updateDriver(world.admin, called.id, { mustAccept: true })
  await updateDriver(world.admin, other.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG5742AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 40 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: called.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/reassign`, world.dispatcher, {
    driverId: other.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const away = await call('POST', `/api/rides/${recorded.ride.id}/accept-by-phone`, world.dispatcher, { driverId: called.id })
  expect(away.status).toBe(409)
  expect(await away.json()).toMatchObject({ data: { code: 'ride_driver_changed' } })
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'assigned', driver_id: other.id, must_accept: true })

  expect((await call('POST', `/api/rides/${recorded.ride.id}/reassign`, world.dispatcher, {
    driverId: called.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const version = await versionOf(recorded.ride.id)
  const accepted = await call('POST', `/api/rides/${recorded.ride.id}/accept-by-phone`, world.dispatcher, { driverId: called.id })
  expect(accepted.status).toBe(200)
  expect(await accepted.json()).toEqual({
    id: recorded.ride.id,
    transferId: recorded.transfer.id,
    state: 'accepted',
    driverId: called.id,
    vehicleId: vehicle.id,
    mustAccept: true,
  })
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'accepted',
    driver_id: called.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  expect(await versionOf(recorded.ride.id)).toEqual(version)
  expect(await phoneAcceptanceAudits(world.tenantId)).toEqual([{
    actor_user_id: world.dispatcherId,
    subject_user_id: null,
    data: {
      rideId: recorded.ride.id,
      driverId: called.id,
      fields: ['state'],
    },
  }])
  expect(await outboxRows(world.tenantId)).toEqual([])
})

it('lets a dispatcher or an admin record acceptance by phone for a Driver with no account', async () => {
  const world = await office('hasg-ph-ok')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911110088' })
  expect(driver.memberUserId).toBeNull()
  await updateDriver(world.admin, driver.id, { mustAccept: true })
  const linked = await linkedDriver(world, 'hasg-ph-ok-driver@example.test', 'Drago Driver', '+385911110077')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8202AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 23 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const path = `/api/rides/${recorded.ride.id}/accept-by-phone`

  const driverRole = await call('POST', path, linked.session, { driverId: driver.id })
  expect(driverRole.status).toBe(403)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'assigned', must_accept: true })
  expect(await phoneAcceptanceAudits(world.tenantId)).toEqual([])

  const accepted = await call('POST', path, world.dispatcher, { driverId: driver.id })
  expect(accepted.status).toBe(200)
  expect(await accepted.json()).toEqual({
    id: recorded.ride.id,
    transferId: recorded.transfer.id,
    state: 'accepted',
    driverId: driver.id,
    vehicleId: vehicle.id,
    mustAccept: true,
  })
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'accepted',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  const audits = await phoneAcceptanceAudits(world.tenantId)
  expect(audits).toEqual([{
    actor_user_id: world.dispatcherId,
    subject_user_id: null,
    data: {
      rideId: recorded.ride.id,
      driverId: driver.id,
      fields: ['state'],
    },
  }])
  expect(JSON.stringify(audits[0]?.data)).not.toContain(phone)
  expect(JSON.stringify(audits[0]?.data)).not.toContain('+385911110088')
  expect(JSON.stringify(audits[0]?.data)).not.toContain(guest)
  expect(JSON.stringify(audits[0]?.data)).not.toContain('ZG8202AA')
  expect(JSON.stringify(audits[0]?.data)).not.toContain('mustAccept')
  expect(JSON.stringify(audits[0]?.data)).not.toContain(driver.name)

  const again = await call('POST', path, world.admin, { driverId: driver.id })
  expect(again.status).toBe(409)
  expect(await again.text()).toContain('ride_not_acceptable')
  expect(await phoneAcceptanceAudits(world.tenantId)).toHaveLength(1)

  const adminRide = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()))
  const adminVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8203AA'))
  expect((await call('POST', `/api/rides/${adminRide.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: adminVehicle.id,
  })).status).toBe(200)
  const byAdmin = await call('POST', `/api/rides/${adminRide.ride.id}/accept-by-phone`, world.admin, { driverId: driver.id })
  expect(byAdmin.status).toBe(200)
  expect(await rideRow(adminRide.ride.id)).toMatchObject({
    state: 'accepted',
    driver_id: driver.id,
    vehicle_id: adminVehicle.id,
    must_accept: true,
  })
  expect(await phoneAcceptanceAudits(world.tenantId)).toEqual([
    audits[0],
    {
      actor_user_id: world.adminUserId,
      subject_user_id: null,
      data: {
        rideId: adminRide.ride.id,
        driverId: driver.id,
        fields: ['state'],
      },
    },
  ])
})

it('refuses phone acceptance when the copied flag is off and from every state other than assigned', async () => {
  const world = await office('hasg-ph-state')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911110088' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8204AA'))
  const pickup = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()

  const flaggedOff = await createTransfer(world.dispatcher, transferBody(world, pickup(25)))
  expect((await call('POST', `/api/rides/${flaggedOff.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const off = await call('POST', `/api/rides/${flaggedOff.ride.id}/accept-by-phone`, world.dispatcher, { driverId: driver.id })
  expect(off.status).toBe(409)
  expect(await off.text()).toContain('ride_not_acceptable')
  expect(await rideRow(flaggedOff.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })

  await updateDriver(world.admin, driver.id, { mustAccept: true })
  const stillOff = await call('POST', `/api/rides/${flaggedOff.ride.id}/accept-by-phone`, world.dispatcher, { driverId: driver.id })
  expect(stillOff.status).toBe(409)
  expect(await rideRow(flaggedOff.ride.id)).toMatchObject({ state: 'assigned', must_accept: false })

  const open = await createTransfer(world.dispatcher, transferBody(world, pickup(26)))
  const unassigned = await call('POST', `/api/rides/${open.ride.id}/accept-by-phone`, world.admin, { driverId: driver.id })
  expect(unassigned.status).toBe(409)
  expect(await unassigned.text()).toContain('ride_not_acceptable')
  expect(await rideRow(open.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, must_accept: null })

  for (const [index, state] of (['done', 'no-show', 'cancelled', 'accepted'] as const).entries()) {
    const recorded = await createTransfer(world.dispatcher, transferBody(world, pickup(27 + index)))
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
    const moved = await withAppTenant(world.tenantId, client => client.query(
      `update app.rides set state = $2 where id = $1 and state = 'assigned'`,
      [recorded.ride.id, state],
    ))
    expect(moved.rowCount).toBe(1)
    const refused = await call('POST', `/api/rides/${recorded.ride.id}/accept-by-phone`, world.dispatcher, { driverId: driver.id })
    expect(refused.status).toBe(409)
    expect(await refused.text()).toContain('ride_not_acceptable')
    expect(await rideRow(recorded.ride.id)).toMatchObject({
      state,
      driver_id: driver.id,
      vehicle_id: vehicle.id,
      must_accept: true,
    })
  }

  expect(await phoneAcceptanceAudits(world.tenantId)).toEqual([])
})

it('hides another Tenant\'s Ride from phone acceptance and writes no audit row', async () => {
  const world = await office('hasg-ph-own')
  const otherFirm = await office('hasg-ph-own-b')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911110088' })
  await updateDriver(world.admin, driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8205AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 32 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)

  const foreign = await call('POST', `/api/rides/${recorded.ride.id}/accept-by-phone`, otherFirm.dispatcher, { driverId: driver.id })
  expect(foreign.status).toBe(404)
  expect(await foreign.text()).not.toContain(phone)
  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  expect(await phoneAcceptanceAudits(world.tenantId)).toEqual([])
  expect(await phoneAcceptanceAudits(otherFirm.tenantId)).toEqual([])
})

it('lets exactly one of an office accept and a Driver accept win', async () => {
  const world = await office('hasg-ph-race')
  const linked = await linkedDriver(world, 'hasg-ph-race-driver@example.test', 'Drago Driver', '+385911110088')
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8206AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 33 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)

  const [officeResult, driverResult] = await Promise.all([
    call('POST', `/api/rides/${recorded.ride.id}/accept-by-phone`, world.dispatcher, { driverId: linked.driver.id }),
    call('POST', `/api/rides/${recorded.ride.id}/accept`, linked.session, {}),
  ])
  const statuses = [officeResult.status, driverResult.status].sort()
  expect(statuses).toEqual([200, 409])
  const winner = officeResult.status === 200 ? officeResult : driverResult
  expect(await winner.json()).toEqual({
    id: recorded.ride.id,
    transferId: recorded.transfer.id,
    state: 'accepted',
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
    mustAccept: true,
  })
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'accepted',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  const audits = await acceptanceRaceAudits(world.tenantId)
  expect(audits).toHaveLength(1)
  const expectedActor = officeResult.status === 200 ? world.dispatcherId : linked.userId
  const expectedAction = officeResult.status === 200 ? 'ride.accepted_by_phone' : 'ride.accepted'
  expect(audits[0]).toEqual({
    action: expectedAction,
    actor_user_id: expectedActor,
    subject_user_id: null,
    data: {
      rideId: recorded.ride.id,
      driverId: linked.driver.id,
      fields: ['state'],
    },
  })
  expect(JSON.stringify(audits[0]?.data)).not.toContain('+385911110088')
})

it('lets exactly one of two office accepts win', async () => {
  const world = await office('hasg-ph-race2')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911110088' })
  expect(driver.memberUserId).toBeNull()
  await updateDriver(world.admin, driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8207AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 34 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)

  const [first, second] = await Promise.all([
    call('POST', `/api/rides/${recorded.ride.id}/accept-by-phone`, world.dispatcher, { driverId: driver.id }),
    call('POST', `/api/rides/${recorded.ride.id}/accept-by-phone`, world.admin, { driverId: driver.id }),
  ])
  const statuses = [first.status, second.status].sort()
  expect(statuses).toEqual([200, 409])
  const winner = first.status === 200 ? first : second
  expect(await winner.json()).toEqual({
    id: recorded.ride.id,
    transferId: recorded.transfer.id,
    state: 'accepted',
    driverId: driver.id,
    vehicleId: vehicle.id,
    mustAccept: true,
  })
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'accepted',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  const audits = await phoneAcceptanceAudits(world.tenantId)
  expect(audits).toHaveLength(1)
  const expectedActor = first.status === 200 ? world.dispatcherId : world.adminUserId
  expect(audits[0]?.actor_user_id).toBe(expectedActor)
  expect(audits[0]?.subject_user_id).toBeNull()
  expect(audits[0]?.data).toEqual({
    rideId: recorded.ride.id,
    driverId: driver.id,
    fields: ['state'],
  })
  expect(await acceptanceAudits(world.tenantId)).toEqual([])
})

async function changeAudits(tenantId: string) {
  const result = await ownerPool.query<{
    action: string
    actor_user_id: string
    subject_user_id: string | null
    data: unknown
  }>(
    `select action::text as action, actor_user_id, subject_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text in ('ride.vehicle_changed', 'ride.cleared', 'ride.reassigned')
     order by occurred_at, id`,
    [tenantId],
  )
  return result.rows
}

it('changes the vehicle, reassigns, and clears, and a driver is refused with no transition', async () => {
  const world = await office('hasg-chg')
  const first = await linkedDriver(world, 'hasg-chg-a@example.test', 'Ana Prva', '+385911110071')
  const second = await linkedDriver(world, 'hasg-chg-b@example.test', 'Iva Druga', '+385911110072')
  await updateDriver(world.admin, first.driver.id, { mustAccept: true })
  await updateDriver(world.admin, second.driver.id, { mustAccept: false })
  const kept = await createVehicle(world.dispatcher, vehicleBody('ZG8301AA'))
  const next = await createVehicle(world.dispatcher, vehicleBody('ZG8302AA'))
  const archived = await createVehicle(world.dispatcher, vehicleBody('ZG8303AA'))
  await archiveVehicle(world.dispatcher, archived.id)
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: first.driver.id,
    vehicleId: kept.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/accept-by-phone`, world.dispatcher, { driverId: first.driver.id })).status).toBe(200)

  const driverVehicle = await call('POST', `/api/rides/${recorded.ride.id}/vehicle`, first.session, { vehicleId: next.id })
  expect(driverVehicle.status).toBe(403)
  const driverClear = await call('POST', `/api/rides/${recorded.ride.id}/clear`, first.session, {})
  expect(driverClear.status).toBe(403)
  const driverReassign = await call('POST', `/api/rides/${recorded.ride.id}/reassign`, first.session, {
    driverId: second.driver.id,
    vehicleId: next.id,
  })
  expect(driverReassign.status).toBe(403)
  expect(await rideRow(recorded.ride.id)).toEqual({
    state: 'accepted',
    driver_id: first.driver.id,
    vehicle_id: kept.id,
    must_accept: true,
  })
  expect(await changeAudits(world.tenantId)).toEqual([])
  expect((await listUpcomingRides(first.session)).rides.map(ride => ride.rideId)).toContain(recorded.ride.id)

  const sameVehicle = await call('POST', `/api/rides/${recorded.ride.id}/vehicle`, world.dispatcher, { vehicleId: kept.id })
  expect(sameVehicle.status).toBe(409)
  expect(await sameVehicle.text()).toContain('ride_vehicle_unchanged')
  expect(await changeAudits(world.tenantId)).toEqual([])

  const archivedVehicle = await call('POST', `/api/rides/${recorded.ride.id}/vehicle`, world.dispatcher, { vehicleId: archived.id })
  expect(archivedVehicle.status).toBe(409)
  expect(await archivedVehicle.text()).toContain('ride_vehicle_archived')
  expect(await rideRow(recorded.ride.id)).toMatchObject({ vehicle_id: kept.id, state: 'accepted', must_accept: true })

  const changed = await call('POST', `/api/rides/${recorded.ride.id}/vehicle`, world.dispatcher, { vehicleId: next.id })
  expect(changed.status).toBe(200)
  const changedBody = await changed.json()
  expect(changedBody).toEqual({
    ride: {
      id: recorded.ride.id,
      transferId: recorded.transfer.id,
      state: 'accepted',
      driverId: first.driver.id,
      vehicleId: next.id,
      mustAccept: true,
    },
    workOrders: [{ driverId: first.driver.id, outcome: 'sent' }],
    relocationWarnings: [],
  })
  expect(JSON.stringify(changedBody)).not.toContain('hasg-chg-a@example.test')

  const sameDriver = await call('POST', `/api/rides/${recorded.ride.id}/reassign`, world.dispatcher, {
    driverId: first.driver.id,
    vehicleId: kept.id,
  })
  expect(sameDriver.status).toBe(409)
  expect(await sameDriver.text()).toContain('ride_same_driver')
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'accepted', driver_id: first.driver.id, must_accept: true })

  const moved = await call('POST', `/api/rides/${recorded.ride.id}/reassign`, world.admin, {
    driverId: second.driver.id,
    vehicleId: kept.id,
  })
  expect(moved.status).toBe(200)
  expect(await moved.json()).toEqual({
    ride: {
      id: recorded.ride.id,
      transferId: recorded.transfer.id,
      state: 'assigned',
      driverId: second.driver.id,
      vehicleId: kept.id,
      mustAccept: false,
    },
    workOrders: [
      { driverId: second.driver.id, outcome: 'sent' },
      { driverId: first.driver.id, outcome: 'sent' },
    ],
    relocationWarnings: [],
  })
  expect((await listUpcomingRides(first.session)).rides.map(ride => ride.rideId)).not.toContain(recorded.ride.id)
  expect((await listUpcomingRides(second.session)).rides.map(ride => ride.rideId)).toContain(recorded.ride.id)

  const cleared = await call('POST', `/api/rides/${recorded.ride.id}/clear`, world.dispatcher, {})
  expect(cleared.status).toBe(200)
  expect(await cleared.json()).toEqual({
    ride: {
      id: recorded.ride.id,
      transferId: recorded.transfer.id,
      state: 'unassigned',
      driverId: null,
      vehicleId: null,
      mustAccept: null,
    },
    workOrders: [{ driverId: second.driver.id, outcome: 'sent' }],
    relocationWarnings: [],
  })
  expect((await listUpcomingRides(second.session)).rides.map(ride => ride.rideId)).not.toContain(recorded.ride.id)

  const again = await call('POST', `/api/rides/${recorded.ride.id}/clear`, world.dispatcher, {})
  expect(again.status).toBe(409)
  expect(await again.text()).toContain('ride_not_open')
  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })

  const audits = await changeAudits(world.tenantId)
  expect(audits.map(row => row.action)).toEqual(['ride.vehicle_changed', 'ride.reassigned', 'ride.cleared'])
  expect(audits[0]).toMatchObject({
    actor_user_id: world.dispatcherId,
    subject_user_id: null,
    data: {
      rideId: recorded.ride.id,
      driverId: first.driver.id,
      vehicleId: next.id,
      fields: ['vehicleId'],
    },
  })
  expect(audits[1]).toMatchObject({
    actor_user_id: world.adminUserId,
    subject_user_id: null,
    data: {
      rideId: recorded.ride.id,
      driverId: second.driver.id,
      vehicleId: kept.id,
      fields: ['state', 'driverId', 'vehicleId', 'mustAccept'],
    },
  })
  expect(audits[2]).toMatchObject({
    actor_user_id: world.dispatcherId,
    subject_user_id: null,
    data: {
      rideId: recorded.ride.id,
      driverId: second.driver.id,
      vehicleId: kept.id,
      fields: ['state', 'driverId', 'vehicleId', 'mustAccept'],
    },
  })
  const stored = JSON.stringify(audits)
  expect(stored).not.toContain('+385911110071')
  expect(stored).not.toContain('ZG8301AA')
  expect(stored).not.toContain(guest)

  const other = await office('hasg-chg-b')
  const foreign = await call('POST', `/api/rides/${recorded.ride.id}/vehicle`, other.dispatcher, { vehicleId: next.id })
  expect(foreign.status).toBe(404)
  expect(await changeAudits(other.tenantId)).toEqual([])
})

async function doneAudits(tenantId: string) {
  const result = await ownerPool.query<{
    actor_user_id: string
    subject_user_id: string | null
    data: { rideId?: string, driverId?: string, fields?: string[] }
  }>(
    `select actor_user_id, subject_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text = 'ride.done'
     order by occurred_at, id`,
    [tenantId],
  )
  return result.rows
}

it('refuses a done body that has a key before a session opens', async () => {
  const world = await office('hasg-done-body')
  const linked = await linkedDriver(world, 'hasg-done-body-driver@example.test', 'Drago Driver', phone)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8401AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 20 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const before = await doneAudits(world.tenantId)

  const keyed = await call('POST', `/api/rides/${recorded.ride.id}/done`, undefined, { note: phone })
  expect(keyed.status).toBe(400)
  expect(await keyed.text()).not.toContain(phone)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/done`, linked.session, { guestName: guest })).status).toBe(400)
  expect((await call('POST', '/api/rides/not-a-ride/done', linked.session, {})).status).toBe(400)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/done`, undefined, {})).status).toBe(401)

  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })
  expect(await doneAudits(world.tenantId)).toEqual(before)
})

it('lets the Driver and the office mark done from assigned when the copied flag is off', async () => {
  const world = await office('hasg-done-off')
  const linked = await linkedDriver(world, 'hasg-done-off-driver@example.test', 'Drago Driver', phone)
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8402AA'))
  const byDriver = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 21 * 60 * 60 * 1000).toISOString()))
  const byOffice = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 22 * 60 * 60 * 1000).toISOString()))
  for (const recorded of [byDriver, byOffice]) {
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: linked.driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
  }

  const driverDone = await call('POST', `/api/rides/${byDriver.ride.id}/done`, linked.session, {})
  expect(driverDone.status).toBe(200)
  expect(await driverDone.json()).toEqual({
    id: byDriver.ride.id,
    transferId: byDriver.transfer.id,
    state: 'done',
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
    mustAccept: false,
  })

  const officeDone = await call('POST', `/api/rides/${byOffice.ride.id}/done`, world.dispatcher, {})
  expect(officeDone.status).toBe(200)
  expect(await officeDone.json()).toMatchObject({ state: 'done', mustAccept: false, driverId: linked.driver.id })

  const upcoming = await listUpcomingRides(linked.session)
  expect(upcoming.rides.map(ride => ride.rideId)).not.toContain(byDriver.ride.id)
  expect(upcoming.rides.map(ride => ride.rideId)).not.toContain(byOffice.ride.id)

  const audits = await doneAudits(world.tenantId)
  expect(audits).toEqual([
    {
      actor_user_id: linked.userId,
      subject_user_id: null,
      data: { rideId: byDriver.ride.id, driverId: linked.driver.id, fields: ['state'] },
    },
    {
      actor_user_id: world.dispatcherId,
      subject_user_id: null,
      data: { rideId: byOffice.ride.id, driverId: linked.driver.id, fields: ['state'] },
    },
  ])
  const stored = JSON.stringify(audits)
  expect(stored).not.toContain(phone)
  expect(stored).not.toContain('ZG8402AA')
  expect(stored).not.toContain(guest)
})

it('refuses done from assigned when the flag is on, and allows it from accepted for the Driver and the office', async () => {
  const world = await office('hasg-done-on')
  const linked = await linkedDriver(world, 'hasg-done-on-driver@example.test', 'Drago Driver', '+385911110841')
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8403AA'))
  const driverRide = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 23 * 60 * 60 * 1000).toISOString()))
  const officeRide = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()))
  for (const recorded of [driverRide, officeRide]) {
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: linked.driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
  }

  const driverEarly = await call('POST', `/api/rides/${driverRide.ride.id}/done`, linked.session, {})
  expect(driverEarly.status).toBe(409)
  expect(await driverEarly.text()).toContain('ride_not_finishable')
  const officeEarly = await call('POST', `/api/rides/${officeRide.ride.id}/done`, world.admin, {})
  expect(officeEarly.status).toBe(409)
  expect(await rideRow(driverRide.ride.id)).toMatchObject({ state: 'assigned', must_accept: true })
  expect(await rideRow(officeRide.ride.id)).toMatchObject({ state: 'assigned', must_accept: true })
  expect(await doneAudits(world.tenantId)).toEqual([])

  expect((await call('POST', `/api/rides/${driverRide.ride.id}/accept`, linked.session, {})).status).toBe(200)
  expect((await call('POST', `/api/rides/${officeRide.ride.id}/accept-by-phone`, world.dispatcher, { driverId: linked.driver.id })).status).toBe(200)

  const driverDone = await call('POST', `/api/rides/${driverRide.ride.id}/done`, linked.session, {})
  expect(driverDone.status).toBe(200)
  expect(await driverDone.json()).toMatchObject({ state: 'done', mustAccept: true })
  const officeDone = await call('POST', `/api/rides/${officeRide.ride.id}/done`, world.admin, {})
  expect(officeDone.status).toBe(200)
  expect(await officeDone.json()).toMatchObject({ state: 'done', mustAccept: true })
  expect((await doneAudits(world.tenantId)).map(row => row.actor_user_id)).toEqual([
    linked.userId,
    world.adminUserId,
  ])
})

it('refuses done from unassigned and from a terminal Ride, and writes no transition', async () => {
  const world = await office('hasg-done-closed')
  const linked = await linkedDriver(world, 'hasg-done-closed-driver@example.test', 'Drago Driver', '+385911110842')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8404AA'))
  const open = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString()))
  const finished = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 26 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${finished.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${finished.ride.id}/done`, linked.session, {})).status).toBe(200)

  const unassignedOffice = await call('POST', `/api/rides/${open.ride.id}/done`, world.dispatcher, {})
  expect(unassignedOffice.status).toBe(409)
  const unassignedDriver = await call('POST', `/api/rides/${open.ride.id}/done`, linked.session, {})
  expect(unassignedDriver.status).toBe(404)
  expect(await rideRow(open.ride.id)).toMatchObject({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })

  const again = await call('POST', `/api/rides/${finished.ride.id}/done`, world.dispatcher, {})
  expect(again.status).toBe(409)
  const accepted = await call('POST', `/api/rides/${finished.ride.id}/accept`, linked.session, {})
  expect(accepted.status).toBe(409)
  expect(await rideRow(finished.ride.id)).toMatchObject({ state: 'done', must_accept: false })
  expect(await doneAudits(world.tenantId)).toHaveLength(1)

  await ownerPool.query(`update app.rides set state = 'no-show' where id = $1`, [finished.ride.id])
  expect((await call('POST', `/api/rides/${finished.ride.id}/done`, world.admin, {})).status).toBe(409)
  expect(await rideRow(finished.ride.id)).toMatchObject({ state: 'no-show' })
  await ownerPool.query(`update app.rides set state = 'cancelled' where id = $1`, [finished.ride.id])
  expect((await call('POST', `/api/rides/${finished.ride.id}/done`, world.admin, {})).status).toBe(409)
  expect(await rideRow(finished.ride.id)).toMatchObject({ state: 'cancelled' })
  expect(await doneAudits(world.tenantId)).toHaveLength(1)
})

it('hides another Driver and another Tenant, and lets the office mark a Driver with no account', async () => {
  const world = await office('hasg-done-hide')
  const linked = await linkedDriver(world, 'hasg-done-hide-driver@example.test', 'Drago Driver', '+385911110843')
  const other = await linkedDriver(world, 'hasg-done-hide-other@example.test', 'Iva Other', '+385911110844')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8405AA'))
  const held = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 27 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${held.ride.id}/assign`, world.dispatcher, {
    driverId: other.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const stolen = await call('POST', `/api/rides/${held.ride.id}/done`, linked.session, {})
  expect(stolen.status).toBe(404)
  expect(await rideRow(held.ride.id)).toMatchObject({ state: 'assigned', driver_id: other.driver.id })

  const foreignWorld = await office('hasg-done-foreign')
  expect((await call('POST', `/api/rides/${held.ride.id}/done`, foreignWorld.dispatcher, {})).status).toBe(404)
  expect(await doneAudits(world.tenantId)).toEqual([])
  expect(await doneAudits(foreignWorld.tenantId)).toEqual([])

  const noAccount = await createDriver(world.dispatcher, { ...driverBody, name: 'Bez računa', phone: '+385911110845' })
  const quiet = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 28 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${quiet.ride.id}/assign`, world.dispatcher, {
    driverId: noAccount.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const marked = await call('POST', `/api/rides/${quiet.ride.id}/done`, world.dispatcher, {})
  expect(marked.status).toBe(200)
  expect(await marked.json()).toMatchObject({ state: 'done', driverId: noAccount.id, mustAccept: false })
  expect(await doneAudits(world.tenantId)).toEqual([{
    actor_user_id: world.dispatcherId,
    subject_user_id: null,
    data: { rideId: quiet.ride.id, driverId: noAccount.id, fields: ['state'] },
  }])
})

async function noShowAudits(tenantId: string, action: 'ride.no_show' | 'ride.no_show_early') {
  const result = await ownerPool.query<{
    actor_user_id: string
    subject_user_id: string | null
    data: { rideId?: string, driverId?: string, fields?: string[], fee?: unknown, price?: unknown }
  }>(
    `select actor_user_id, subject_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text = $2
     order by occurred_at, id`,
    [tenantId, action],
  )
  return result.rows
}

async function transferPrice(transferId: string) {
  const result = await ownerPool.query<{ price: string }>(
    `select price::text as price from app.transfers where id = $1`,
    [transferId],
  )
  return result.rows[0]?.price
}

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60 * 1000).toISOString()
}

it('refuses a no-show body that has a key before a session opens', async () => {
  const world = await office('hasg-noshow-body')
  const linked = await linkedDriver(world, 'hasg-noshow-body-driver@example.test', 'Drago Driver', '+385911110901')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8501AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(120)))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)

  const keyed = await call('POST', `/api/rides/${recorded.ride.id}/no-show`, undefined, { note: phone })
  expect(keyed.status).toBe(400)
  expect(await keyed.text()).not.toContain(phone)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/no-show`, linked.session, { fee: '10.00' })).status).toBe(400)
  expect((await call('POST', '/api/rides/not-a-ride/no-show', linked.session, {})).status).toBe(400)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/no-show`, undefined, {})).status).toBe(401)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'assigned', must_accept: false })
  expect(await noShowAudits(world.tenantId, 'ride.no_show')).toEqual([])
  expect(await noShowAudits(world.tenantId, 'ride.no_show_early')).toEqual([])
})

it('lets the Driver and the office mark a No-show from assigned when the copied flag is off and the wait has elapsed', async () => {
  const world = await office('hasg-noshow-off')
  const linked = await linkedDriver(world, 'hasg-noshow-off-driver@example.test', 'Drago Driver', '+385911110902')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8502AA'))
  const byDriver = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(400)))
  const byOffice = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(200)))
  for (const recorded of [byDriver, byOffice]) {
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: linked.driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
  }
  const priceBefore = await transferPrice(byDriver.transfer.id)

  const driverMarked = await call('POST', `/api/rides/${byDriver.ride.id}/no-show`, linked.session, {})
  expect(driverMarked.status).toBe(200)
  expect(await driverMarked.json()).toEqual({
    id: byDriver.ride.id,
    transferId: byDriver.transfer.id,
    state: 'no-show',
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
    mustAccept: false,
  })
  const officeMarked = await call('POST', `/api/rides/${byOffice.ride.id}/no-show`, world.dispatcher, {})
  expect(officeMarked.status).toBe(200)
  expect(await officeMarked.json()).toMatchObject({ state: 'no-show', mustAccept: false, driverId: linked.driver.id })

  const upcoming = await listUpcomingRides(linked.session)
  expect(upcoming.rides.map(ride => ride.rideId)).not.toContain(byDriver.ride.id)
  expect(upcoming.rides.map(ride => ride.rideId)).not.toContain(byOffice.ride.id)
  expect(await transferPrice(byDriver.transfer.id)).toBe(priceBefore)

  const audits = await noShowAudits(world.tenantId, 'ride.no_show')
  expect(audits).toEqual([
    {
      actor_user_id: linked.userId,
      subject_user_id: null,
      data: { rideId: byDriver.ride.id, driverId: linked.driver.id, fields: ['state'] },
    },
    {
      actor_user_id: world.dispatcherId,
      subject_user_id: null,
      data: { rideId: byOffice.ride.id, driverId: linked.driver.id, fields: ['state'] },
    },
  ])
  const stored = JSON.stringify(audits)
  expect(audits.every(row => Object.keys(row.data).sort().join() === 'driverId,fields,rideId')).toBe(true)
  expect(stored).not.toContain(phone)
  expect(stored).not.toContain(guest)
  expect(await noShowAudits(world.tenantId, 'ride.no_show_early')).toEqual([])
})

it('refuses a No-show from assigned when the flag is on, and allows it from accepted after the wait', async () => {
  const world = await office('hasg-noshow-on')
  const linked = await linkedDriver(world, 'hasg-noshow-on-driver@example.test', 'Drago Driver', '+385911110903')
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8503AA'))
  const driverRide = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(400)))
  const officeRide = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(200)))
  for (const recorded of [driverRide, officeRide]) {
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: linked.driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
  }

  const driverEarly = await call('POST', `/api/rides/${driverRide.ride.id}/no-show`, linked.session, {})
  expect(driverEarly.status).toBe(409)
  expect(await driverEarly.text()).toContain('ride_not_no_show')
  const officeEarly = await call('POST', `/api/rides/${officeRide.ride.id}/no-show`, world.admin, {})
  expect(officeEarly.status).toBe(409)
  expect(await rideRow(driverRide.ride.id)).toMatchObject({ state: 'assigned', must_accept: true })
  expect(await rideRow(officeRide.ride.id)).toMatchObject({ state: 'assigned', must_accept: true })
  expect(await noShowAudits(world.tenantId, 'ride.no_show')).toEqual([])

  expect((await call('POST', `/api/rides/${driverRide.ride.id}/accept`, linked.session, {})).status).toBe(200)
  expect((await call('POST', `/api/rides/${officeRide.ride.id}/accept-by-phone`, world.dispatcher, { driverId: linked.driver.id })).status).toBe(200)

  const driverMarked = await call('POST', `/api/rides/${driverRide.ride.id}/no-show`, linked.session, {})
  expect(driverMarked.status).toBe(200)
  expect(await driverMarked.json()).toMatchObject({ state: 'no-show', mustAccept: true })
  const officeMarked = await call('POST', `/api/rides/${officeRide.ride.id}/no-show`, world.admin, {})
  expect(officeMarked.status).toBe(200)
  expect((await noShowAudits(world.tenantId, 'ride.no_show')).map(row => row.actor_user_id)).toEqual([
    linked.userId,
    world.adminUserId,
  ])
})

it('refuses a Driver No-show before the wait and lets the office mark it early', async () => {
  const world = await office('hasg-noshow-early')
  const linked = await linkedDriver(world, 'hasg-noshow-early-driver@example.test', 'Drago Driver', '+385911110904')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8504AA'))
  const driverRide = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(10)))
  const officeRide = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString()))
  for (const recorded of [driverRide, officeRide]) {
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: linked.driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
  }

  const tooEarly = await call('POST', `/api/rides/${driverRide.ride.id}/no-show`, linked.session, {})
  expect(tooEarly.status).toBe(409)
  expect(await tooEarly.text()).toContain('no_show_too_early')
  expect(await rideRow(driverRide.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })
  expect(await noShowAudits(world.tenantId, 'ride.no_show')).toEqual([])
  expect(await noShowAudits(world.tenantId, 'ride.no_show_early')).toEqual([])

  const early = await call('POST', `/api/rides/${officeRide.ride.id}/no-show`, world.dispatcher, {})
  expect(early.status).toBe(200)
  expect(await early.json()).toMatchObject({ state: 'no-show' })
  expect(await noShowAudits(world.tenantId, 'ride.no_show_early')).toEqual([{
    actor_user_id: world.dispatcherId,
    subject_user_id: null,
    data: { rideId: officeRide.ride.id, driverId: linked.driver.id, fields: ['state'] },
  }])
  expect(await noShowAudits(world.tenantId, 'ride.no_show')).toEqual([])
})

it('counts an airport No-show wait from the landing, or from the pickup when the landing is empty', async () => {
  const world = await office('hasg-noshow-airport')
  const linked = await linkedDriver(world, 'hasg-noshow-airport-driver@example.test', 'Drago Driver', '+385911110905')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8505AA'))
  const recorded = await createTransfer(world.dispatcher, { ...transferBody(world, minutesAgo(40)), airportMark: true })
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)

  const beforeLanding = await call('POST', `/api/rides/${recorded.ride.id}/no-show`, linked.session, {})
  expect(beforeLanding.status).toBe(409)
  expect(await beforeLanding.text()).toContain('no_show_too_early')
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'assigned' })

  const landing = minutesAgo(120)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/landing`, world.dispatcher, { landingAt: landing })).status).toBe(200)
  const afterLanding = await call('POST', `/api/rides/${recorded.ride.id}/no-show`, linked.session, {})
  expect(afterLanding.status).toBe(200)
  expect(await afterLanding.json()).toMatchObject({ state: 'no-show' })
  expect(await noShowAudits(world.tenantId, 'ride.no_show')).toHaveLength(1)
})

it('uses a landing or an airport mark changed before the No-show, and the waits read at the attempt', async () => {
  const world = await office('hasg-noshow-clock')
  const linked = await linkedDriver(world, 'hasg-noshow-clock-driver@example.test', 'Drago Driver', '+385911110906')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8506AA'))
  const marked = await createTransfer(world.dispatcher, { ...transferBody(world, minutesAgo(180)), airportMark: true })
  const waited = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(10)))
  for (const recorded of [marked, waited]) {
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: linked.driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
  }
  expect((await call('POST', `/api/rides/${marked.ride.id}/landing`, linked.session, { landingAt: minutesAgo(10) })).status).toBe(200)

  const stillAirport = await call('POST', `/api/rides/${marked.ride.id}/no-show`, linked.session, {})
  expect(stillAirport.status).toBe(409)
  expect(await stillAirport.text()).toContain('no_show_too_early')
  await ownerPool.query(`update app.transfers set airport_mark = false where id = $1`, [marked.transfer.id])
  const elsewhere = await call('POST', `/api/rides/${marked.ride.id}/no-show`, linked.session, {})
  expect(elsewhere.status).toBe(200)
  expect(await elsewhere.json()).toMatchObject({ state: 'no-show' })

  const beforeWaitChange = await call('POST', `/api/rides/${waited.ride.id}/no-show`, linked.session, {})
  expect(beforeWaitChange.status).toBe(409)
  expect(await rideRow(waited.ride.id)).toMatchObject({ state: 'assigned' })
  await ownerPool.query(`update app.tenant_settings set elsewhere_wait_minutes = 5 where tenant_id = $1`, [world.tenantId])
  const afterWaitChange = await call('POST', `/api/rides/${waited.ride.id}/no-show`, linked.session, {})
  expect(afterWaitChange.status).toBe(200)
  expect(await noShowAudits(world.tenantId, 'ride.no_show_early')).toEqual([])
  expect(await noShowAudits(world.tenantId, 'ride.no_show')).toHaveLength(2)
})

it('refuses a further transition after a No-show, and a refused no-show writes nothing', async () => {
  const world = await office('hasg-noshow-closed')
  const linked = await linkedDriver(world, 'hasg-noshow-closed-driver@example.test', 'Drago Driver', '+385911110907')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8507AA'))
  const open = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(120)))
  const finished = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(130)))
  expect((await call('POST', `/api/rides/${finished.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${finished.ride.id}/no-show`, linked.session, {})).status).toBe(200)

  expect((await call('POST', `/api/rides/${open.ride.id}/no-show`, world.dispatcher, {})).status).toBe(409)
  expect((await call('POST', `/api/rides/${open.ride.id}/no-show`, linked.session, {})).status).toBe(404)
  expect(await rideRow(open.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, must_accept: null })

  expect((await call('POST', `/api/rides/${finished.ride.id}/no-show`, world.dispatcher, {})).status).toBe(409)
  expect((await call('POST', `/api/rides/${finished.ride.id}/done`, world.admin, {})).status).toBe(409)
  expect((await call('POST', `/api/rides/${finished.ride.id}/accept`, linked.session, {})).status).toBe(409)
  expect((await call('POST', `/api/rides/${finished.ride.id}/cancel`, world.dispatcher, {})).status).toBe(409)
  expect((await call('POST', `/api/rides/${finished.ride.id}/decline`, linked.session, {})).status).toBe(409)
  expect((await call('POST', `/api/rides/${finished.ride.id}/landing`, world.dispatcher, { landingAt: minutesAgo(20) })).status).toBe(409)
  expect(await rideRow(finished.ride.id)).toMatchObject({
    state: 'no-show',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })
  expect(await noShowAudits(world.tenantId, 'ride.no_show')).toHaveLength(1)
  expect(await doneAudits(world.tenantId)).toEqual([])
})

it('hides another Driver and another Tenant from a No-show, and lets the office mark a Driver with no account', async () => {
  const world = await office('hasg-noshow-hide')
  const linked = await linkedDriver(world, 'hasg-noshow-hide-driver@example.test', 'Drago Driver', '+385911110908')
  const other = await linkedDriver(world, 'hasg-noshow-hide-other@example.test', 'Iva Other', '+385911110909')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8508AA'))
  const held = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(120)))
  expect((await call('POST', `/api/rides/${held.ride.id}/assign`, world.dispatcher, {
    driverId: other.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${held.ride.id}/no-show`, linked.session, {})).status).toBe(404)
  expect(await rideRow(held.ride.id)).toMatchObject({ state: 'assigned', driver_id: other.driver.id })

  const foreignWorld = await office('hasg-noshow-foreign')
  expect((await call('POST', `/api/rides/${held.ride.id}/no-show`, foreignWorld.dispatcher, {})).status).toBe(404)
  expect(await noShowAudits(world.tenantId, 'ride.no_show')).toEqual([])
  expect(await noShowAudits(foreignWorld.tenantId, 'ride.no_show')).toEqual([])

  const noAccount = await createDriver(world.dispatcher, { ...driverBody, name: 'Bez računa', phone: '+385911110910' })
  const quiet = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(400)))
  expect((await call('POST', `/api/rides/${quiet.ride.id}/assign`, world.dispatcher, {
    driverId: noAccount.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  const marked = await call('POST', `/api/rides/${quiet.ride.id}/no-show`, world.admin, {})
  expect(marked.status).toBe(200)
  expect(await marked.json()).toMatchObject({ state: 'no-show', driverId: noAccount.id, mustAccept: false })
  expect(await noShowAudits(world.tenantId, 'ride.no_show')).toEqual([{
    actor_user_id: world.adminUserId,
    subject_user_id: null,
    data: { rideId: quiet.ride.id, driverId: noAccount.id, fields: ['state'] },
  }])
})

async function cancelAudits(tenantId: string) {
  const result = await ownerPool.query<{
    actor_user_id: string
    subject_user_id: string | null
    data: { rideId?: string, driverId?: string | null, fields?: string[] }
  }>(
    `select actor_user_id, subject_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text = 'ride.cancelled'
     order by occurred_at, id`,
    [tenantId],
  )
  return result.rows
}

it('refuses a cancel body that has a key before a session opens', async () => {
  const world = await office('hasg-cancel-body')
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 29 * 60 * 60 * 1000).toISOString()))
  const before = await cancelAudits(world.tenantId)

  const keyed = await call('POST', `/api/rides/${recorded.ride.id}/cancel`, undefined, { note: phone })
  expect(keyed.status).toBe(400)
  expect(await keyed.text()).not.toContain(phone)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/cancel`, world.dispatcher, { guestName: guest })).status).toBe(400)
  expect((await call('POST', '/api/rides/not-a-ride/cancel', world.dispatcher, {})).status).toBe(400)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/cancel`, undefined, {})).status).toBe(401)

  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })
  expect(await cancelAudits(world.tenantId)).toEqual(before)
})

it('lets a dispatcher or an admin cancel from unassigned, assigned, and accepted, and the Ride leaves the upcoming list', async () => {
  const world = await office('hasg-cancel-open')
  const linked = await linkedDriver(world, 'hasg-cancel-open-driver@example.test', 'Drago Driver', '+385911110850')
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8501AA'))
  const open = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 30 * 60 * 60 * 1000).toISOString()))
  const assigned = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 31 * 60 * 60 * 1000).toISOString()))
  const accepted = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 32 * 60 * 60 * 1000).toISOString()))
  for (const recorded of [assigned, accepted]) {
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: linked.driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
  }
  expect((await call('POST', `/api/rides/${accepted.ride.id}/accept`, linked.session, {})).status).toBe(200)
  expect((await listUpcomingRides(linked.session)).rides.map(ride => ride.rideId)).toEqual([
    assigned.ride.id,
    accepted.ride.id,
  ])

  const openCancel = await call('POST', `/api/rides/${open.ride.id}/cancel`, world.dispatcher, {})
  expect(openCancel.status).toBe(200)
  expect(await openCancel.json()).toEqual({
    ride: {
      id: open.ride.id,
      transferId: open.transfer.id,
      state: 'cancelled',
      driverId: null,
      vehicleId: null,
      mustAccept: null,
    },
    workOrders: [],
  })

  const assignedCancel = await call('POST', `/api/rides/${assigned.ride.id}/cancel`, world.admin, {})
  expect(assignedCancel.status).toBe(200)
  expect(await assignedCancel.json()).toMatchObject({
    ride: {
      state: 'cancelled',
      driverId: linked.driver.id,
      vehicleId: vehicle.id,
      mustAccept: true,
    },
    workOrders: [{ driverId: linked.driver.id, outcome: 'sent' }],
  })

  const acceptedCancel = await call('POST', `/api/rides/${accepted.ride.id}/cancel`, world.dispatcher, {})
  expect(acceptedCancel.status).toBe(200)
  expect(await rideRow(accepted.ride.id)).toMatchObject({
    state: 'cancelled',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  expect((await listUpcomingRides(linked.session)).rides).toEqual([])

  const audits = await cancelAudits(world.tenantId)
  expect(audits).toEqual([
    {
      actor_user_id: world.dispatcherId,
      subject_user_id: null,
      data: { rideId: open.ride.id, driverId: null, fields: ['state'] },
    },
    {
      actor_user_id: world.adminUserId,
      subject_user_id: null,
      data: { rideId: assigned.ride.id, driverId: linked.driver.id, fields: ['state'] },
    },
    {
      actor_user_id: world.dispatcherId,
      subject_user_id: null,
      data: { rideId: accepted.ride.id, driverId: linked.driver.id, fields: ['state'] },
    },
  ])
  const stored = JSON.stringify(audits)
  expect(stored).not.toContain('+385911110850')
  expect(stored).not.toContain('ZG8501AA')
  expect(stored).not.toContain(guest)
})

it('refuses a driver, a terminal Ride, and a further transition, and writes no cancel', async () => {
  const world = await office('hasg-cancel-closed')
  const linked = await linkedDriver(world, 'hasg-cancel-closed-driver@example.test', 'Drago Driver', '+385911110851')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8502AA'))
  const other = await createVehicle(world.dispatcher, vehicleBody('ZG8503AA'))
  const held = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 33 * 60 * 60 * 1000).toISOString()))
  const finished = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 34 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${held.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${finished.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${finished.ride.id}/done`, linked.session, {})).status).toBe(200)

  const driverCancel = await call('POST', `/api/rides/${held.ride.id}/cancel`, linked.session, {})
  expect(driverCancel.status).toBe(403)
  expect(await rideRow(held.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })
  expect(await cancelAudits(world.tenantId)).toEqual([])

  const doneCancel = await call('POST', `/api/rides/${finished.ride.id}/cancel`, world.dispatcher, {})
  expect(doneCancel.status).toBe(409)
  expect(await doneCancel.text()).toContain('ride_not_cancellable')
  expect(await rideRow(finished.ride.id)).toMatchObject({ state: 'done' })

  await ownerPool.query(`update app.rides set state = 'no-show' where id = $1`, [finished.ride.id])
  expect((await call('POST', `/api/rides/${finished.ride.id}/cancel`, world.admin, {})).status).toBe(409)
  expect(await rideRow(finished.ride.id)).toMatchObject({ state: 'no-show' })
  expect(await cancelAudits(world.tenantId)).toEqual([])

  const cancelled = await call('POST', `/api/rides/${held.ride.id}/cancel`, world.dispatcher, {})
  expect(cancelled.status).toBe(200)
  const again = await call('POST', `/api/rides/${held.ride.id}/cancel`, world.admin, {})
  expect(again.status).toBe(409)
  expect((await call('POST', `/api/rides/${held.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(409)
  expect((await call('POST', `/api/rides/${held.ride.id}/accept`, linked.session, {})).status).toBe(409)
  expect((await call('POST', `/api/rides/${held.ride.id}/accept-by-phone`, world.dispatcher, { driverId: linked.driver.id })).status).toBe(409)
  expect((await call('POST', `/api/rides/${held.ride.id}/done`, world.dispatcher, {})).status).toBe(409)
  expect((await call('POST', `/api/rides/${held.ride.id}/clear`, world.dispatcher, {})).status).toBe(409)
  expect((await call('POST', `/api/rides/${held.ride.id}/vehicle`, world.dispatcher, { vehicleId: other.id })).status).toBe(409)
  expect((await call('POST', `/api/rides/${held.ride.id}/reassign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(409)
  expect(await rideRow(held.ride.id)).toMatchObject({
    state: 'cancelled',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })
  expect(await cancelAudits(world.tenantId)).toHaveLength(1)
  await expect(withAppTenant(world.tenantId, client => client.query('delete from app.rides'))).rejects.toMatchObject({ code: '42501' })
  expect(await rideRow(held.ride.id)).toMatchObject({ state: 'cancelled' })
})

it('emails a cancelled work order with no price, and a rejected send leaves the Ride cancelled', async () => {
  const world = await office('hasg-cancel-mail')
  await updateUserLocale(world.dispatcher, 'en')
  const address = 'ana-cancel@example.test'
  const guestName = 'Gost Otkaz'
  const tabla = 'TABLA-OTKAZ'
  const pickup = 'Zračna luka Izmišljena'
  const dropOff = 'Hotel Park'
  const driver = await createDriver(world.dispatcher, {
    ...driverBody,
    name: 'Ana Cancel',
    phone: '+385911110185',
    email: address,
  })
  const blank = await createDriver(world.dispatcher, {
    ...driverBody,
    name: 'Marko Blank',
    phone: '+385911110186',
  })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9185AA'))
  const recorded = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(0, '00:30')),
    guestName,
    price: 42.5,
    payment: 'cash',
    tabla,
  })
  await assignRide(world.dispatcher, { rideId: recorded.ride.id, driverId: driver.id, vehicleId: vehicle.id })
  const sent: Array<{ to: string, subject: string, text: string, html: string }> = []
  const cancelled = await cancelRide(world.dispatcher, recorded.ride.id, {}, {
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder(mail) {
        sent.push(mail)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(cancelled.ride).toMatchObject({
    state: 'cancelled',
    driverId: driver.id,
    vehicleId: vehicle.id,
  })
  expect(cancelled.workOrders).toEqual([{ driverId: driver.id, outcome: 'sent' }])
  expect(JSON.stringify(cancelled)).not.toContain(address)
  expect(sent).toHaveLength(1)
  expect(sent[0]?.to).toBe(address)
  expect(sent[0]?.subject).toBe(`Otkazano · ${midnightDeparture} · Zračna luka Izmišljena`)
  expect(sent[0]?.text.startsWith('Otkazano\n')).toBe(true)
  expect(sent[0]?.text).toContain(`Polazište: ${pickup}`)
  expect(sent[0]?.text).toContain(`Odredište: ${dropOff}`)
  expect(sent[0]?.text).toContain(`Gost: ${guestName}`)
  expect(sent[0]?.text).toContain(`Tabla: ${tabla}`)
  expect(sent[0]?.text).not.toContain('Cijena')
  expect(sent[0]?.text).not.toContain('42,50')
  expect(sent[0]?.text).not.toContain('Plaćanje')
  expect(sent[0]?.text).not.toContain('Gotovina')
  expect(sent[0]?.html).not.toContain('href=')
  const audits = await cancelAudits(world.tenantId)
  expect(audits.map(row => row.data.rideId)).toEqual([recorded.ride.id])
  expect(JSON.stringify(audits)).not.toContain(address)
  expect(JSON.stringify(audits)).not.toContain(guestName)
  expect(JSON.stringify(audits)).not.toContain('email')

  const quiet = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(1, '00:30')),
    guestName,
    tabla,
  })
  const untouched: string[] = []
  const none = await cancelRide(world.dispatcher, quiet.ride.id, {}, {
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder(mail) {
        untouched.push(mail.to)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(none.ride).toMatchObject({ state: 'cancelled', driverId: null, vehicleId: null })
  expect(none.workOrders).toEqual([])
  expect(untouched).toEqual([])

  const blankRide = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(2, '00:30')),
    guestName,
    price: 42.5,
    payment: 'cash',
    tabla,
  })
  await assignRide(world.dispatcher, { rideId: blankRide.ride.id, driverId: blank.id, vehicleId: vehicle.id })
  const blankSent: string[] = []
  const noEmail = await cancelRide(world.dispatcher, blankRide.ride.id, {}, {
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder(mail) {
        blankSent.push(mail.to)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(noEmail.ride.state).toBe('cancelled')
  expect(noEmail.workOrders).toEqual([{ driverId: blank.id, outcome: 'no_email' }])
  expect(blankSent).toEqual([])
  expect(JSON.stringify(noEmail)).not.toContain(address)

  const logs = captureLogs()
  const failedRide = await createTransfer(world.dispatcher, {
    ...transferBody(world, mailPickup(3, '00:30')),
    guestName,
    price: 42.5,
    payment: 'cash',
    tabla,
  })
  await assignRide(world.dispatcher, { rideId: failedRide.ride.id, driverId: driver.id, vehicleId: vehicle.id })
  const failed = await cancelRide(world.dispatcher, failedRide.ride.id, {}, {
    logger: logs.logger,
    mailer: {
      async sendInvitation() {},
      async sendWorkOrder() {
        throw new Error(`rejected ${address} ${guestName} ${tabla} ${pickup} ${dropOff}`)
      },
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
      async sendPasswordChanged() {},
      async sendPasswordReset() {},
    },
  })
  expect(failed.workOrders).toEqual([{ driverId: driver.id, outcome: 'failed' }])
  expect(failed.ride.state).toBe('cancelled')
  expect(await rideRow(failedRide.ride.id)).toMatchObject({
    state: 'cancelled',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
  })
  const line = JSON.stringify(logs.lines()[0])
  expect(line).toContain(failedRide.ride.id)
  expect(line).toContain(driver.id)
  expect(line).not.toContain(address)
  expect(line).not.toContain(guestName)
  expect(line).not.toContain(tabla)
  expect(line).not.toContain(pickup)
  expect(line).not.toContain(dropOff)
  const stored = await ownerPool.query<{ action: string }>(
    `select action::text as action from app.audit_entry
     where tenant_id = $1 and data->>'rideId' = $2
     order by occurred_at, id`,
    [world.tenantId, failedRide.ride.id],
  )
  expect(stored.rows.map(row => row.action).filter(action => action.startsWith('ride.'))).toEqual(['ride.assigned', 'ride.cancelled'])
})

it('hides another Tenant from cancel and writes no audit row', async () => {
  const world = await office('hasg-cancel-hide')
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 35 * 60 * 60 * 1000).toISOString()))
  const foreign = await office('hasg-cancel-foreign')
  expect((await call('POST', `/api/rides/${recorded.ride.id}/cancel`, foreign.dispatcher, {})).status).toBe(404)
  expect((await call('POST', `/api/rides/${crypto.randomUUID()}/cancel`, world.admin, {})).status).toBe(404)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'unassigned' })
  expect(await cancelAudits(world.tenantId)).toEqual([])
  expect(await cancelAudits(foreign.tenantId)).toEqual([])
})

async function transferRows(ids: string[]) {
  const result = await ownerPool.query<{
    id: string
    version: number
    group_passenger_count: number | null
    price: string
    link: string | null
  }>(
    `select id, version, group_passenger_count, price::text as price, link
     from app.transfers
     where id = any($1::uuid[])
     order by id`,
    [ids],
  )
  return result.rows
}

async function outboxRows(tenantId: string) {
  const result = await ownerPool.query<{
    ride_id: string | null
    driver_id: string | null
    work_order_status: string | null
  }>(
    `select ride_id, driver_id, work_order_status
     from app.mail_outbox
     where tenant_id = $1
     order by created_at, id`,
    [tenantId],
  )
  return result.rows
}

it('cancels a main Transfer and its unfinished extra vehicles, and leaves a finished one', async () => {
  const world = await office('hasg-cancel-group')
  const address = 'ana-group@example.test'
  const driver = await createDriver(world.dispatcher, {
    ...driverBody,
    name: 'Ana Grupa',
    phone: '+385911114650',
    email: address,
  })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG4650AA'))
  const partner = await createPartner(world.dispatcher, { name: 'Mora Grupa' })
  const pickup = new Date(Date.now() + 40 * 60 * 60 * 1000).toISOString()
  const main = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    guestName: 'Gost Glavni',
    price: 42.5,
  })
  const assigned = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    price: 0,
    guestName: 'Gost Dodan',
    mainTransferId: main.transfer.id,
    groupPassengerCount: 12,
    mainVersion: 0,
  })
  const handed = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    price: 0,
    guestName: 'Gost Predan',
    mainTransferId: main.transfer.id,
  })
  const finished = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    price: 0,
    guestName: 'Gost Gotov',
    mainTransferId: main.transfer.id,
  })
  const handedOff = await handOffRide(world.dispatcher, handed.ride.id, { partnerId: partner.id, version: 0 })
  expect(handedOff.ride).toMatchObject({ state: 'handed_off', partnerId: partner.id, driverId: null })
  await assignRide(world.dispatcher, { rideId: finished.ride.id, driverId: driver.id, vehicleId: vehicle.id })
  expect((await call('POST', `/api/rides/${finished.ride.id}/done`, world.dispatcher, {})).status).toBe(200)
  await assignRide(world.dispatcher, { rideId: assigned.ride.id, driverId: driver.id, vehicleId: vehicle.id })

  const day = operationalDateInTimeZone('Europe/Zagreb', new Date(pickup))
  const listed = await listTransferDay(world.dispatcher, day)
  expect(listed.rides.find(row => row.rideId === main.ride.id)?.unfinishedExtraVehicleCount).toBe(2)
  expect(listed.rides.find(row => row.rideId === assigned.ride.id)?.unfinishedExtraVehicleCount).toBe(0)
  expect(listed.rides.find(row => row.rideId === finished.ride.id)?.unfinishedExtraVehicleCount).toBe(0)

  const transferIds = [main.transfer.id, assigned.transfer.id, handed.transfer.id, finished.transfer.id]
  const beforeTransfers = await transferRows(transferIds)
  const beforeMail = await outboxRows(world.tenantId)

  const response = await call('POST', `/api/rides/${main.ride.id}/cancel`, world.dispatcher, {})
  expect(response.status).toBe(200)
  const body = await response.json() as {
    ride: { id: string, state: string, driverId: string | null }
    workOrders: { driverId: string, outcome: string }[]
    cancelled: {
      ride: { id: string, transferId: string, state: string, driverId: string | null, vehicleId: string | null, mustAccept: boolean | null }
      workOrders: { driverId: string, outcome: string }[]
    }[]
  }
  const unfinished = [assigned, handed].sort((left, right) => left.transfer.id < right.transfer.id ? -1 : 1)
  expect(body.ride).toMatchObject({ id: main.ride.id, state: 'cancelled', driverId: null })
  expect(body.workOrders).toEqual([])
  expect(body.cancelled.map(member => ({
    id: member.ride.id,
    state: member.ride.state,
    driverId: member.ride.driverId,
    workOrders: member.workOrders,
  }))).toEqual([
    { id: main.ride.id, state: 'cancelled', driverId: null, workOrders: [] },
    ...unfinished.map(extra => ({
      id: extra.ride.id,
      state: 'cancelled',
      driverId: extra.ride.id === assigned.ride.id ? driver.id : null,
      workOrders: extra.ride.id === assigned.ride.id ? [{ driverId: driver.id, outcome: 'sent' }] : [],
    })),
  ])
  expect(JSON.stringify(body)).not.toContain(address)
  expect(JSON.stringify(body)).not.toContain(finished.ride.id)

  expect(await rideRow(main.ride.id)).toMatchObject({ state: 'cancelled', driver_id: null, vehicle_id: null, must_accept: null })
  expect(await rideRow(assigned.ride.id)).toMatchObject({
    state: 'cancelled',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })
  expect(await rideRow(handed.ride.id)).toMatchObject({
    state: 'cancelled',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
  })
  expect(await rideRow(finished.ride.id)).toMatchObject({
    state: 'done',
    driver_id: driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })
  expect(await transferRows(transferIds)).toEqual(beforeTransfers)

  const audits = await cancelAudits(world.tenantId)
  // One transaction stamps the same instant on every entry, so the id
  // order is not the write order. Each cancelled Ride has one entry.
  const byRide = (rows: typeof audits) => [...rows].sort((left, right) => (left.data.rideId ?? '').localeCompare(right.data.rideId ?? ''))
  expect(byRide(audits).map(row => row.data)).toEqual(byRide([
    { actor_user_id: world.dispatcherId, subject_user_id: null, data: { rideId: main.ride.id, driverId: null, fields: ['state'] } },
    ...unfinished.map(extra => ({
      actor_user_id: world.dispatcherId,
      subject_user_id: null,
      data: {
        rideId: extra.ride.id,
        driverId: extra.ride.id === handed.ride.id ? partner.id : driver.id,
        fields: ['state'] as string[],
      },
    })),
  ]).map(row => row.data))
  expect(audits.every(row => row.actor_user_id === world.dispatcherId && row.subject_user_id === null)).toBe(true)
  const stored = JSON.stringify(audits)
  expect(stored).not.toContain(address)
  expect(stored).not.toContain('Gost Glavni')
  expect(stored).not.toContain('Gost Dodan')
  expect(stored).not.toContain('Gost Predan')
  expect(stored).not.toContain('Gost Gotov')
  expect(stored).not.toContain('Mora Grupa')
  // A uuid can contain the digits of the group count. The count is not a field.
  expect(stored).not.toContain('groupPassengerCount')

  const cancelledMail = (await outboxRows(world.tenantId)).filter(row => row.work_order_status === 'cancelled')
  expect(cancelledMail).toEqual([{ ride_id: assigned.ride.id, driver_id: driver.id, work_order_status: 'cancelled' }])
  expect((await outboxRows(world.tenantId)).filter(row => row.work_order_status !== 'cancelled')).toEqual(beforeMail)
})

it('a failure while cancelling one member leaves the group, the audit log, and the mail outbox unchanged', async () => {
  const world = await office('hasg-cancel-group-fail')
  const driver = await createDriver(world.dispatcher, {
    ...driverBody,
    name: 'Ana Povrat',
    phone: '+385911114651',
    email: 'ana-rollback@example.test',
  })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG4651AA'))
  const pickup = new Date(Date.now() + 42 * 60 * 60 * 1000).toISOString()
  const main = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    guestName: 'Gost Povrat',
    price: 42.5,
  })
  const extra = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    price: 0,
    guestName: 'Gost Clan',
    mainTransferId: main.transfer.id,
    groupPassengerCount: 12,
    mainVersion: 0,
  })
  await assignRide(world.dispatcher, { rideId: extra.ride.id, driverId: driver.id, vehicleId: vehicle.id })
  const rideIds = [main.ride.id, extra.ride.id]
  const transferIds = [main.transfer.id, extra.transfer.id]
  const beforeRides = await ownerPool.query(
    `select id, state, driver_id, vehicle_id, must_accept, partner_id
     from app.rides where id = any($1::uuid[]) order by id`,
    [rideIds],
  )
  const beforeTransfers = await transferRows(transferIds)
  const beforeAudits = await cancelAudits(world.tenantId)
  const beforeMail = await outboxRows(world.tenantId)
  // The extra vehicle's cancel update fails. The main Transfer was already
  // written in that transaction, so a commit would leave half the group.
  const constraint = 'rides_group_cancel_member_fail'
  await ownerPool.query(`alter table app.rides drop constraint if exists ${constraint}`)
  try {
    await ownerPool.query(
      `alter table app.rides add constraint ${constraint} check (id <> '${extra.ride.id}'::uuid or state <> 'cancelled')`,
    )
    const response = await call('POST', `/api/rides/${main.ride.id}/cancel`, world.dispatcher, {}).catch(() => null)
    if (response !== null) {
      const text = await response.text()
      expect(response.status).toBeGreaterThanOrEqual(500)
      expect(text).not.toContain('Gost Povrat')
      expect(text).not.toContain('ana-rollback@example.test')
    }
    const afterRides = await ownerPool.query(
      `select id, state, driver_id, vehicle_id, must_accept, partner_id
       from app.rides where id = any($1::uuid[]) order by id`,
      [rideIds],
    )
    expect(afterRides.rows).toEqual(beforeRides.rows)
    expect(await transferRows(transferIds)).toEqual(beforeTransfers)
    expect(await cancelAudits(world.tenantId)).toEqual(beforeAudits)
    expect(await outboxRows(world.tenantId)).toEqual(beforeMail)
  }
  finally {
    await ownerPool.query(`alter table app.rides drop constraint if exists ${constraint}`)
  }
})

it('an extra vehicle whose cancel writes nothing rolls the whole group back', async () => {
  const world = await office('hasg-cancel-group-miss')
  const pickup = new Date(Date.now() + 43 * 60 * 60 * 1000).toISOString()
  const main = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    guestName: 'Gost Propust',
    price: 42.5,
  })
  const extra = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    price: 0,
    guestName: 'Gost Prazan',
    mainTransferId: main.transfer.id,
    groupPassengerCount: 12,
    mainVersion: 0,
  })
  const rideIds = [main.ride.id, extra.ride.id]
  const transferIds = [main.transfer.id, extra.transfer.id]
  const beforeRides = await ownerPool.query(
    `select id, state, driver_id, vehicle_id, must_accept, partner_id
     from app.rides where id = any($1::uuid[]) order by id`,
    [rideIds],
  )
  const beforeTransfers = await transferRows(transferIds)
  const beforeAudits = await cancelAudits(world.tenantId)
  const beforeMail = await outboxRows(world.tenantId)
  // The main Ride's cancel closes the extra vehicle first, so the extra's
  // own update matches nothing. Committing would leave the main cancelled.
  const trigger = 'rides_group_cancel_extra_miss'
  const fn = 'group_cancel_extra_already_closed'
  await ownerPool.query(`drop trigger if exists ${trigger} on app.rides`)
  await ownerPool.query(`drop function if exists app.${fn}()`)
  await ownerPool.query(`
    create function app.${fn}()
    returns trigger
    language plpgsql
    as $fn$
    begin
      if new.id = '${main.ride.id}'::uuid
         and new.state = 'cancelled'
         and old.state is distinct from 'cancelled' then
        update app.rides
        set state = 'cancelled', partner_id = null
        where id = '${extra.ride.id}'::uuid;
      end if;
      return new;
    end;
    $fn$
  `)
  await ownerPool.query(`create trigger ${trigger} before update on app.rides
    for each row execute function app.${fn}()`)
  try {
    const response = await call('POST', `/api/rides/${main.ride.id}/cancel`, world.dispatcher, {})
    const text = await response.text()
    expect(response.status).toBe(409)
    expect(text).not.toContain('Gost Propust')
    expect(text).not.toContain('Gost Prazan')
    expect(await ownerPool.query(
      `select id, state, driver_id, vehicle_id, must_accept, partner_id
       from app.rides where id = any($1::uuid[]) order by id`,
      [rideIds],
    )).toMatchObject({ rows: beforeRides.rows })
    expect(await transferRows(transferIds)).toEqual(beforeTransfers)
    expect(await cancelAudits(world.tenantId)).toEqual(beforeAudits)
    expect(await outboxRows(world.tenantId)).toEqual(beforeMail)
  }
  finally {
    await ownerPool.query(`drop trigger if exists ${trigger} on app.rides`)
    await ownerPool.query(`drop function if exists app.${fn}()`)
  }
})

it('cancelling an extra vehicle leaves the main Transfer, its group count, and its price', async () => {
  const world = await office('hasg-cancel-extra')
  const pickup = new Date(Date.now() + 44 * 60 * 60 * 1000).toISOString()
  const main = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    guestName: 'Gost Sam',
    price: 42.5,
  })
  const extra = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup),
    price: 0,
    guestName: 'Gost Samo',
    mainTransferId: main.transfer.id,
    groupPassengerCount: 12,
    mainVersion: 0,
  })
  const before = await transferRows([main.transfer.id, extra.transfer.id])

  const response = await call('POST', `/api/rides/${extra.ride.id}/cancel`, world.dispatcher, {})
  expect(response.status).toBe(200)
  const body = await response.json() as { ride: { id: string, state: string }, workOrders: unknown[], cancelled?: unknown }
  expect(body.ride).toMatchObject({ id: extra.ride.id, state: 'cancelled' })
  expect(body.workOrders).toEqual([])
  expect(body.cancelled).toBeUndefined()

  expect(await rideRow(main.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null })
  expect(await rideRow(extra.ride.id)).toMatchObject({ state: 'cancelled' })
  expect(await transferRows([main.transfer.id, extra.transfer.id])).toEqual(before)
  expect(await cancelAudits(world.tenantId)).toEqual([{
    actor_user_id: world.dispatcherId,
    subject_user_id: null,
    data: { rideId: extra.ride.id, driverId: null, fields: ['state'] },
  }])
})

async function declineAudits(tenantId: string) {
  const result = await ownerPool.query<{
    actor_user_id: string
    subject_user_id: string | null
    data: { rideId?: string, driverId?: string, vehicleId?: string, fields?: string[] }
  }>(
    `select actor_user_id, subject_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text = 'ride.declined'
     order by occurred_at, id`,
    [tenantId],
  )
  return result.rows
}

async function declineAlertRows(tenantId: string) {
  const result = await ownerPool.query<{ ride_id: string, driver_id: string, kind: string }>(
    `select ride_id, driver_id, kind from app.ride_alert where tenant_id = $1 order by created_at, id`,
    [tenantId],
  )
  return result.rows
}

it('refuses a decline body that has a key before a session opens', async () => {
  const world = await office('hasg-dec-body')
  const linked = await linkedDriver(world, 'hasg-dec-body-driver@example.test', 'Drago Driver', '+385911110851')
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8501AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 30 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)

  const keyed = await call('POST', `/api/rides/${recorded.ride.id}/decline`, undefined, { note: phone })
  expect(keyed.status).toBe(400)
  expect(await keyed.text()).not.toContain(phone)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/decline`, linked.session, { guestName: guest })).status).toBe(400)
  expect((await call('POST', '/api/rides/not-a-ride/decline', linked.session, {})).status).toBe(400)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/decline`, undefined, {})).status).toBe(401)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/decline`, world.dispatcher, {})).status).toBe(403)

  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: false,
  })
  expect(await declineAudits(world.tenantId)).toEqual([])
  expect(await declineAlertRows(world.tenantId)).toEqual([])
})

it('declines an assigned Ride, with the copied flag off or on, and the board names that Driver', async () => {
  const world = await office('hasg-dec-off')
  const linked = await linkedDriver(world, 'hasg-dec-off-driver@example.test', 'Drago Driver', '+385911110852')
  const must = await linkedDriver(world, 'hasg-dec-on-driver@example.test', 'Nika Vozač', '+385911110853')
  await updateDriver(world.admin, must.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8502AA'))
  const otherVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8502BB'))
  const day = addCalendarDays(calendarDateInTimeZone('Europe/Zagreb', new Date()), 4)
  const pickupAt = instantFromWallClock(`${day}T12:00`, 'Europe/Zagreb').toISOString()
  const plain = await createTransfer(world.dispatcher, transferBody(world, pickupAt))
  const waiting = await createTransfer(world.dispatcher, { ...transferBody(world, pickupAt), guestName: 'Ivo Ivić' })
  expect((await call('POST', `/api/rides/${plain.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${waiting.ride.id}/assign`, world.dispatcher, {
    driverId: must.driver.id,
    vehicleId: otherVehicle.id,
  })).status).toBe(200)

  const declined = await call('POST', `/api/rides/${plain.ride.id}/decline`, linked.session, {})
  expect(declined.status).toBe(200)
  expect(await declined.json()).toEqual({
    id: plain.ride.id,
    transferId: plain.transfer.id,
    state: 'unassigned',
    driverId: null,
    vehicleId: null,
    mustAccept: null,
  })
  const waitingDeclined = await call('POST', `/api/rides/${waiting.ride.id}/decline`, must.session, {})
  expect(waitingDeclined.status).toBe(200)
  expect(await waitingDeclined.json()).toMatchObject({ state: 'unassigned', driverId: null, vehicleId: null, mustAccept: null })

  expect((await listUpcomingRides(linked.session)).rides.map(ride => ride.rideId)).not.toContain(plain.ride.id)
  expect((await listUpcomingRides(must.session)).rides.map(ride => ride.rideId)).not.toContain(waiting.ride.id)

  const dayList = await listTransferDay(world.dispatcher, day)
  expect(dayList.declineAlerts.map(alert => ({
    rideId: alert.rideId,
    driverId: alert.driverId,
    driverName: alert.driverName,
    guestName: alert.guestName,
  }))).toEqual([
    {
      rideId: plain.ride.id,
      driverId: linked.driver.id,
      driverName: 'Drago Driver',
      guestName: guest,
    },
    {
      rideId: waiting.ride.id,
      driverId: must.driver.id,
      driverName: 'Nika Vozač',
      guestName: 'Ivo Ivić',
    },
  ])

  await archiveDriver(world.dispatcher, linked.driver.id)
  await archiveDriver(world.dispatcher, must.driver.id)
  const afterArchive = await listTransferDay(world.dispatcher, day)
  expect(afterArchive.declineAlerts.map(alert => alert.driverName)).toEqual(['Drago Driver', 'Nika Vozač'])

  const audits = await declineAudits(world.tenantId)
  expect(audits).toEqual([
    {
      actor_user_id: linked.userId,
      subject_user_id: null,
      data: {
        rideId: plain.ride.id,
        driverId: linked.driver.id,
        vehicleId: vehicle.id,
        fields: ['state', 'driverId', 'vehicleId', 'mustAccept'],
      },
    },
    {
      actor_user_id: must.userId,
      subject_user_id: null,
      data: {
        rideId: waiting.ride.id,
        driverId: must.driver.id,
        vehicleId: otherVehicle.id,
        fields: ['state', 'driverId', 'vehicleId', 'mustAccept'],
      },
    },
  ])
  const stored = JSON.stringify(audits)
  expect(stored).not.toContain('+385911110852')
  expect(stored).not.toContain('ZG8502AA')
  expect(stored).not.toContain('ZG8502BB')
  expect(stored).not.toContain(guest)
  expect(stored).not.toContain('Ivo Ivić')
  expect(await declineAlertRows(world.tenantId)).toEqual([
    { ride_id: plain.ride.id, driver_id: linked.driver.id, kind: 'declined' },
    { ride_id: waiting.ride.id, driver_id: must.driver.id, kind: 'declined' },
  ])
})

it('refuses a decline from accepted and writes no transition', async () => {
  const world = await office('hasg-dec-acc')
  const linked = await linkedDriver(world, 'hasg-dec-acc-driver@example.test', 'Drago Driver', '+385911110854')
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8503AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 31 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/accept`, linked.session, {})).status).toBe(200)

  const refused = await call('POST', `/api/rides/${recorded.ride.id}/decline`, linked.session, {})
  expect(refused.status).toBe(409)
  expect(await refused.text()).toContain('ride_not_declinable')
  expect(await rideRow(recorded.ride.id)).toMatchObject({
    state: 'accepted',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })
  expect((await listUpcomingRides(linked.session)).rides.map(ride => ride.rideId)).toContain(recorded.ride.id)
  expect(await declineAudits(world.tenantId)).toEqual([])
  expect(await declineAlertRows(world.tenantId)).toEqual([])

  const other = await linkedDriver(world, 'hasg-dec-other@example.test', 'Drugi Vozač', '+385911110855')
  const stolen = await call('POST', `/api/rides/${recorded.ride.id}/decline`, other.session, {})
  expect(stolen.status).toBe(404)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'accepted', driver_id: linked.driver.id })

  const foreign = await office('hasg-dec-foreign')
  expect((await call('POST', `/api/rides/${recorded.ride.id}/decline`, foreign.dispatcher, {})).status).toBe(403)
  expect(await declineAudits(world.tenantId)).toEqual([])
  expect(await declineAlertRows(foreign.tenantId)).toEqual([])
})

async function landingAt(rideId: string) {
  const result = await ownerPool.query<{ landing_at: Date | null }>(
    `select t.landing_at
     from app.transfers as t
     join app.rides as r on r.transfer_id = t.id and r.tenant_id = t.tenant_id
     where r.id = $1`,
    [rideId],
  )
  return result.rows[0]?.landing_at ?? null
}

async function landingAudits(tenantId: string) {
  const result = await ownerPool.query<{
    actor_user_id: string
    subject_user_id: string | null
    data: { rideId?: string, driverId?: string | null, fields?: string[] }
  }>(
    `select actor_user_id, subject_user_id, data from app.audit_entry
     where tenant_id = $1 and action::text = 'ride.landing_recorded'
     order by occurred_at, id`,
    [tenantId],
  )
  return result.rows
}

const pastLanding = '2026-01-15T09:30:00.000Z'
const laterLanding = '2026-01-15T10:00:00.000Z'

it('refuses a landing body that is not an instant before a session opens', async () => {
  const world = await office('hasg-land-body')
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 33 * 60 * 60 * 1000).toISOString()))
  const before = await landingAudits(world.tenantId)

  const keyed = await call('POST', `/api/rides/${recorded.ride.id}/landing`, undefined, { landingAt: pastLanding, note: phone })
  expect(keyed.status).toBe(400)
  expect(await keyed.text()).not.toContain(phone)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/landing`, world.dispatcher, {})).status).toBe(400)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/landing`, world.dispatcher, { landingAt: 'yesterday' })).status).toBe(400)
  expect((await call('POST', '/api/rides/not-a-ride/landing', world.dispatcher, { landingAt: pastLanding })).status).toBe(400)
  expect((await call('POST', `/api/rides/${recorded.ride.id}/landing`, undefined, { landingAt: pastLanding })).status).toBe(401)

  const future = await call('POST', `/api/rides/${recorded.ride.id}/landing`, world.dispatcher, {
    landingAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  })
  expect(future.status).toBe(409)
  expect(await future.text()).toContain('landing_time_in_future')

  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null })
  expect(await landingAt(recorded.ride.id)).toBeNull()
  expect(await landingAudits(world.tenantId)).toEqual(before)
})

it('lets a dispatcher or an admin record and clear a landing time on an unfinished Ride without moving it', async () => {
  const world = await office('hasg-land-office')
  const linked = await linkedDriver(world, 'hasg-land-office-driver@example.test', 'Drago Driver', '+385911110860')
  await updateDriver(world.admin, linked.driver.id, { mustAccept: true })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8601AA'))
  const open = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 34 * 60 * 60 * 1000).toISOString()))
  const accepted = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${accepted.ride.id}/assign`, world.dispatcher, {
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
  })).status).toBe(200)
  expect((await call('POST', `/api/rides/${accepted.ride.id}/accept`, linked.session, {})).status).toBe(200)

  const recorded = await call('POST', `/api/rides/${open.ride.id}/landing`, world.dispatcher, { landingAt: pastLanding })
  expect(recorded.status).toBe(200)
  expect(await recorded.json()).toMatchObject({
    id: open.ride.id,
    state: 'unassigned',
    driverId: null,
    vehicleId: null,
    mustAccept: null,
    landingAt: pastLanding,
  })
  expect(await rideRow(open.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null })

  const kept = await call('POST', `/api/rides/${accepted.ride.id}/landing`, world.admin, { landingAt: pastLanding })
  expect(kept.status).toBe(200)
  expect(await kept.json()).toMatchObject({
    state: 'accepted',
    driverId: linked.driver.id,
    vehicleId: vehicle.id,
    mustAccept: true,
    landingAt: pastLanding,
  })
  expect(await rideRow(accepted.ride.id)).toMatchObject({
    state: 'accepted',
    driver_id: linked.driver.id,
    vehicle_id: vehicle.id,
    must_accept: true,
  })

  const cleared = await call('POST', `/api/rides/${open.ride.id}/landing`, world.dispatcher, { landingAt: null })
  expect(cleared.status).toBe(200)
  expect(await cleared.json()).toMatchObject({ state: 'unassigned', landingAt: null })
  expect(await landingAt(open.ride.id)).toBeNull()

  const audits = await landingAudits(world.tenantId)
  expect(audits).toEqual([
    {
      actor_user_id: world.dispatcherId,
      subject_user_id: null,
      data: { rideId: open.ride.id, driverId: null, fields: ['landingAt'] },
    },
    {
      actor_user_id: world.adminUserId,
      subject_user_id: null,
      data: { rideId: accepted.ride.id, driverId: linked.driver.id, fields: ['landingAt'] },
    },
    {
      actor_user_id: world.dispatcherId,
      subject_user_id: null,
      data: { rideId: open.ride.id, driverId: null, fields: ['landingAt'] },
    },
  ])
  const stored = JSON.stringify(audits)
  expect(stored).not.toContain(pastLanding)
  expect(stored).not.toContain(phone)
  expect(stored).not.toContain(guest)
  expect(stored).not.toContain('ZG8601AA')
})

it('lets the assigned Driver record a landing time, and refuses another Driver, a finished Ride, and another Tenant', async () => {
  const world = await office('hasg-land-driver')
  const otherFirm = await office('hasg-land-driver-b')
  const owner = await linkedDriver(world, 'hasg-land-driver-own@example.test', 'Drago Driver', '+385911110861')
  const other = await linkedDriver(world, 'hasg-land-driver-other@example.test', 'Neda Neno', '+385911110862')
  await updateDriver(world.admin, owner.driver.id, { mustAccept: false })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG8602AA'))
  const assigned = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 40 * 60 * 60 * 1000).toISOString()))
  const finished = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 42 * 60 * 60 * 1000).toISOString()))
  for (const recorded of [assigned, finished]) {
    expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: owner.driver.id,
      vehicleId: vehicle.id,
    })).status).toBe(200)
  }

  const byDriver = await call('POST', `/api/rides/${assigned.ride.id}/landing`, owner.session, { landingAt: laterLanding })
  expect(byDriver.status).toBe(200)
  expect(await byDriver.json()).toMatchObject({
    state: 'assigned',
    driverId: owner.driver.id,
    landingAt: laterLanding,
  })
  expect(await rideRow(assigned.ride.id)).toMatchObject({
    state: 'assigned',
    driver_id: owner.driver.id,
    must_accept: false,
  })

  const stolen = await call('POST', `/api/rides/${assigned.ride.id}/landing`, other.session, { landingAt: pastLanding })
  expect(stolen.status).toBe(404)
  expect(await landingAt(assigned.ride.id)).toEqual(new Date(laterLanding))

  const unassigned = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 44 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${unassigned.ride.id}/landing`, owner.session, { landingAt: pastLanding })).status).toBe(404)
  expect(await landingAt(unassigned.ride.id)).toBeNull()

  expect((await call('POST', `/api/rides/${finished.ride.id}/landing`, world.dispatcher, { landingAt: pastLanding })).status).toBe(200)
  expect((await call('POST', `/api/rides/${finished.ride.id}/done`, owner.session, {})).status).toBe(200)
  const closed = await call('POST', `/api/rides/${finished.ride.id}/landing`, world.dispatcher, { landingAt: null })
  expect(closed.status).toBe(409)
  expect(await closed.text()).toContain('landing_time_closed')
  expect(await rideRow(finished.ride.id)).toMatchObject({ state: 'done' })
  expect(await landingAt(finished.ride.id)).toEqual(new Date(pastLanding))

  await ownerPool.query(`update app.rides set state = 'no-show' where id = $1`, [assigned.ride.id])
  const noShow = await call('POST', `/api/rides/${assigned.ride.id}/landing`, world.admin, { landingAt: null })
  expect(noShow.status).toBe(409)
  expect(await landingAt(assigned.ride.id)).toEqual(new Date(laterLanding))

  const cancelled = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 46 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${cancelled.ride.id}/landing`, world.dispatcher, { landingAt: pastLanding })).status).toBe(200)
  expect((await call('POST', `/api/rides/${cancelled.ride.id}/cancel`, world.dispatcher, {})).status).toBe(200)
  expect((await call('POST', `/api/rides/${cancelled.ride.id}/landing`, world.admin, { landingAt: null })).status).toBe(409)
  expect(await rideRow(cancelled.ride.id)).toMatchObject({ state: 'cancelled' })
  expect(await landingAt(cancelled.ride.id)).toEqual(new Date(pastLanding))

  const foreign = await call('POST', `/api/rides/${finished.ride.id}/landing`, otherFirm.dispatcher, { landingAt: null })
  expect(foreign.status).toBe(404)
  expect(await landingAt(finished.ride.id)).toEqual(new Date(pastLanding))
  expect(await landingAudits(otherFirm.tenantId)).toEqual([])

  const audits = await landingAudits(world.tenantId)
  expect(audits.map(row => row.actor_user_id)).toEqual([
    owner.userId,
    world.dispatcherId,
    world.dispatcherId,
  ])
  expect(audits[0]).toMatchObject({
    subject_user_id: null,
    data: { rideId: assigned.ride.id, driverId: owner.driver.id, fields: ['landingAt'] },
  })
  const refused = JSON.stringify(audits)
  expect(refused).not.toContain(laterLanding)
  expect(refused).not.toContain('+385911110862')
})

it('refuses a stale assign, writes nothing, and appends no audit entry', async () => {
  const world = await office('hasg-ver-assign-stale')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112001' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9301AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()))
  const before = await auditCount(world.tenantId)

  const refused = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 1,
  })
  expect(refused.status).toBe(409)
  const text = await refused.text()
  expect(text).toContain('stale_save')
  expect(text).not.toContain(guest)
  expect(text).not.toContain(world.dispatcherId)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, vehicle_id: null })
  expect(await versionOf(recorded.ride.id)).toMatchObject({ version: 0, data_changed_at: null, data_changed_by: null })
  expect(await auditCount(world.tenantId)).toBe(before)
})

it('a fresh assign bumps the version and the day read names that member', async () => {
  const world = await office('hasg-ver-assign-fresh')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112002' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9302AA'))
  const pickup = new Date(Date.now() + 5 * 60 * 60 * 1000)
  const recorded = await createTransfer(world.dispatcher, transferBody(world, pickup.toISOString()))
  const day = operationalDateInTimeZone('Europe/Zagreb', pickup)
  const opened = (await listTransferDay(world.dispatcher, day)).rides.find(ride => ride.rideId === recorded.ride.id)
  expect(opened).toMatchObject({ version: 0, changedAt: null, changedByName: null })

  const saved = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 0,
  })
  expect(saved.status).toBe(200)
  const stamp = await versionOf(recorded.ride.id)
  expect(stamp.version).toBe(1)
  expect(stamp.data_changed_by).toBe(world.dispatcherId)
  expect(stamp.data_changed_at).toBeInstanceOf(Date)
  const row = (await listTransferDay(world.dispatcher, day)).rides.find(ride => ride.rideId === recorded.ride.id)
  expect(row).toMatchObject({ version: 1, changedByName: 'Dino Dispatcher' })
  expect(row?.changedAt).toBe(stamp.data_changed_at?.toISOString())
  expect(JSON.stringify(row)).not.toContain(world.dispatcherId)
})

it('refuses a stale vehicle change even when the vehicle would stay, and a fresh one bumps', async () => {
  const world = await office('hasg-ver-vehicle')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112003' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9303AA'))
  const other = await createVehicle(world.dispatcher, vehicleBody('ZG9303BB'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 0,
  })).status).toBe(200)
  const before = await auditCount(world.tenantId)

  const unchanged = await call('POST', `/api/rides/${recorded.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: vehicle.id,
    version: 0,
  })
  expect(unchanged.status).toBe(409)
  expect(await unchanged.text()).toContain('stale_save')
  expect(await rideRow(recorded.ride.id)).toMatchObject({ vehicle_id: vehicle.id })
  expect(await versionOf(recorded.ride.id)).toMatchObject({ version: 1 })
  expect(await auditCount(world.tenantId)).toBe(before)

  const saved = await call('POST', `/api/rides/${recorded.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: other.id,
    version: 1,
  })
  expect(saved.status).toBe(200)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ vehicle_id: other.id })
  expect(await versionOf(recorded.ride.id)).toMatchObject({ version: 2, data_changed_by: world.dispatcherId })
})

it('refuses a stale reassignment and a fresh one bumps', async () => {
  const world = await office('hasg-ver-reassign')
  const first = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112004' })
  const second = await createDriver(world.dispatcher, { ...driverBody, name: 'Neda Neno', phone: '+385911112005' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9304AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: first.id,
    vehicleId: vehicle.id,
    version: 0,
  })).status).toBe(200)
  const before = await auditCount(world.tenantId)

  const stale = await call('POST', `/api/rides/${recorded.ride.id}/reassign`, world.dispatcher, {
    driverId: second.id,
    vehicleId: vehicle.id,
    version: 0,
  })
  expect(stale.status).toBe(409)
  expect(await stale.text()).toContain('stale_save')
  expect(await rideRow(recorded.ride.id)).toMatchObject({ driver_id: first.id })
  expect(await auditCount(world.tenantId)).toBe(before)

  const saved = await call('POST', `/api/rides/${recorded.ride.id}/reassign`, world.admin, {
    driverId: second.id,
    vehicleId: vehicle.id,
    version: 1,
  })
  expect(saved.status).toBe(200)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ driver_id: second.id, state: 'assigned' })
  expect(await versionOf(recorded.ride.id)).toMatchObject({ version: 2, data_changed_by: world.adminUserId })
})

it('refuses a stale clear and a fresh one bumps', async () => {
  const world = await office('hasg-ver-clear')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112006' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9305AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 0,
  })).status).toBe(200)
  const before = await auditCount(world.tenantId)

  const stale = await call('POST', `/api/rides/${recorded.ride.id}/clear`, world.dispatcher, { version: 0 })
  expect(stale.status).toBe(409)
  expect(await stale.text()).toContain('stale_save')
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'assigned', driver_id: driver.id })
  expect(await auditCount(world.tenantId)).toBe(before)

  const saved = await call('POST', `/api/rides/${recorded.ride.id}/clear`, world.dispatcher, { version: 1 })
  expect(saved.status).toBe(200)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'unassigned', driver_id: null, vehicle_id: null })
  expect(await versionOf(recorded.ride.id)).toMatchObject({ version: 2, data_changed_by: world.dispatcherId })
})

it('rejects a missing, fractional, or negative version before it writes', async () => {
  const world = await office('hasg-ver-shape')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112007' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9306AA'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()))
  const before = await auditCount(world.tenantId)
  const headers = new Headers(world.dispatcher)
  headers.set('content-type', 'application/json')
  const missing = await callRides(new Request(`http://localhost/api/rides/${recorded.ride.id}/assign`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ driverId: driver.id, vehicleId: vehicle.id }),
  }))
  expect(missing.status).toBe(400)

  const fraction = await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 1.5,
  })
  expect(fraction.status).toBe(400)
  const negative = await call('POST', `/api/rides/${recorded.ride.id}/clear`, world.dispatcher, { version: -1 })
  expect(negative.status).toBe(400)
  expect(await rideRow(recorded.ride.id)).toMatchObject({ state: 'unassigned' })
  expect(await versionOf(recorded.ride.id)).toMatchObject({ version: 0 })
  expect(await auditCount(world.tenantId)).toBe(before)
})

it('lets exactly one of two assigns with the same version pass', async () => {
  const world = await office('hasg-ver-race')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112008' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9307AA'))
  const other = await createVehicle(world.dispatcher, vehicleBody('ZG9307BB'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString()))
  const [first, second] = await Promise.all([
    call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
      driverId: driver.id,
      vehicleId: vehicle.id,
      version: 0,
    }),
    call('POST', `/api/rides/${recorded.ride.id}/assign`, world.admin, {
      driverId: driver.id,
      vehicleId: other.id,
      version: 0,
    }),
  ])
  const statuses = [first.status, second.status].sort()
  expect(statuses).toEqual([200, 409])
  const loser = first.status === 409 ? first : second
  expect(await loser.text()).toContain('stale_save')
  expect((await versionOf(recorded.ride.id)).version).toBe(1)
  expect(await assignmentAudits(world.tenantId)).toHaveLength(1)
})

it('an overlap refusal leaves the version, and confirm with that same version passes', async () => {
  const world = await office('hasg-ver-ovlp')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112009' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9308AA'))
  await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112010' })
  await createVehicle(world.dispatcher, vehicleBody('ZG9308BB'))
  const start = new Date(Date.now() + 10 * 60 * 60 * 1000)
  const held = await createTransfer(world.dispatcher, transferBody(world, start.toISOString()))
  const next = await createTransfer(world.dispatcher, transferBody(world, new Date(start.getTime() + 30 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${held.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 0,
  })).status).toBe(200)

  const refused = await call('POST', `/api/rides/${next.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 0,
  })
  expect(refused.status).toBe(409)
  expect(await refused.text()).toContain('ride_overlap')
  expect(await versionOf(next.ride.id)).toMatchObject({ version: 0, data_changed_by: null })
  const before = await auditCount(world.tenantId)

  const confirmed = await call('POST', `/api/rides/${next.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 0,
    confirm: true,
  })
  expect(confirmed.status).toBe(200)
  expect((await versionOf(next.ride.id)).version).toBe(1)
  expect(await auditCount(world.tenantId)).toBe(before + 1)
})

it('driver and office state actions leave the version, so the office save opened before them is not stale', async () => {
  const world = await office('hasg-ver-states')
  const pickup = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()

  const accepting = await linkedDriver(world, 'hasg-ver-states-acc@example.test', 'Drago Driver', '+385911112010')
  await updateDriver(world.admin, accepting.driver.id, { mustAccept: true })
  const declining = await linkedDriver(world, 'hasg-ver-states-dec@example.test', 'Neda Neno', '+385911112011')
  const finishing = await linkedDriver(world, 'hasg-ver-states-done@example.test', 'Ivo Gotov', '+385911112012')
  const absent = await linkedDriver(world, 'hasg-ver-states-ns@example.test', 'Tea Nema', '+385911112013')
  const phoning = await createDriver(world.dispatcher, { ...driverBody, name: 'Marko Telefon', phone: '+385911112014' })
  await updateDriver(world.admin, phoning.id, { mustAccept: true })
  const early = await createDriver(world.dispatcher, { ...driverBody, name: 'Roko Rani', phone: '+385911112015' })
  const cancelling = await createDriver(world.dispatcher, { ...driverBody, name: 'Luka Otkaz', phone: '+385911112016' })

  const acceptVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9310AA'))
  const acceptNext = await createVehicle(world.dispatcher, vehicleBody('ZG9310BB'))
  const declineVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9311AA'))
  const doneVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9312AA'))
  const doneNext = await createVehicle(world.dispatcher, vehicleBody('ZG9312BB'))
  const noShowVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9313AA'))
  const noShowNext = await createVehicle(world.dispatcher, vehicleBody('ZG9313BB'))
  const phoneVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9314AA'))
  const phoneNext = await createVehicle(world.dispatcher, vehicleBody('ZG9314BB'))
  const earlyVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9315AA'))
  const earlyNext = await createVehicle(world.dispatcher, vehicleBody('ZG9315BB'))
  const cancelVehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9316AA'))
  const cancelNext = await createVehicle(world.dispatcher, vehicleBody('ZG9316BB'))

  const accepted = await createTransfer(world.dispatcher, transferBody(world, pickup(12)))
  const declined = await createTransfer(world.dispatcher, transferBody(world, pickup(15)))
  const finished = await createTransfer(world.dispatcher, transferBody(world, pickup(18)))
  const noShow = await createTransfer(world.dispatcher, transferBody(world, minutesAgo(120)))
  const phoned = await createTransfer(world.dispatcher, transferBody(world, pickup(21)))
  const earlyRide = await createTransfer(world.dispatcher, transferBody(world, pickup(24)))
  const cancelled = await createTransfer(world.dispatcher, transferBody(world, pickup(27)))

  const assignments: Array<[string, string, string]> = [
    [accepted.ride.id, accepting.driver.id, acceptVehicle.id],
    [declined.ride.id, declining.driver.id, declineVehicle.id],
    [finished.ride.id, finishing.driver.id, doneVehicle.id],
    [noShow.ride.id, absent.driver.id, noShowVehicle.id],
    [phoned.ride.id, phoning.id, phoneVehicle.id],
    [earlyRide.ride.id, early.id, earlyVehicle.id],
    [cancelled.ride.id, cancelling.id, cancelVehicle.id],
  ]
  for (const [rideId, driverId, vehicleId] of assignments) {
    expect((await call('POST', `/api/rides/${rideId}/assign`, world.dispatcher, {
      driverId,
      vehicleId,
      version: 0,
    })).status).toBe(200)
    expect((await versionOf(rideId)).version).toBe(1)
  }

  expect((await call('POST', `/api/rides/${accepted.ride.id}/accept`, accepting.session, {})).status).toBe(200)
  expect((await versionOf(accepted.ride.id)).version).toBe(1)
  expect((await call('POST', `/api/rides/${accepted.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: acceptNext.id,
    version: 1,
  })).status).toBe(200)
  expect((await versionOf(accepted.ride.id)).version).toBe(2)

  expect((await call('POST', `/api/rides/${declined.ride.id}/decline`, declining.session, {})).status).toBe(200)
  expect(await versionOf(declined.ride.id)).toMatchObject({ version: 1, data_changed_by: world.dispatcherId })
  expect((await call('POST', `/api/rides/${declined.ride.id}/assign`, world.dispatcher, {
    driverId: declining.driver.id,
    vehicleId: declineVehicle.id,
    version: 1,
  })).status).toBe(200)
  expect((await versionOf(declined.ride.id)).version).toBe(2)

  expect((await call('POST', `/api/rides/${finished.ride.id}/done`, finishing.session, {})).status).toBe(200)
  expect((await versionOf(finished.ride.id)).version).toBe(1)
  const doneSave = await call('POST', `/api/rides/${finished.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: doneNext.id,
    version: 1,
  })
  expect(doneSave.status).toBe(409)
  expect(await doneSave.text()).toContain('ride_not_open')
  expect((await versionOf(finished.ride.id)).version).toBe(1)

  expect((await call('POST', `/api/rides/${noShow.ride.id}/no-show`, absent.session, {})).status).toBe(200)
  expect((await versionOf(noShow.ride.id)).version).toBe(1)
  const noShowSave = await call('POST', `/api/rides/${noShow.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: noShowNext.id,
    version: 1,
  })
  expect(noShowSave.status).toBe(409)
  const noShowText = await noShowSave.text()
  expect(noShowText).toContain('ride_not_open')
  expect(noShowText).not.toContain('stale_save')
  expect((await versionOf(noShow.ride.id)).version).toBe(1)

  expect((await call('POST', `/api/rides/${phoned.ride.id}/accept-by-phone`, world.dispatcher, { driverId: phoning.id })).status).toBe(200)
  expect((await versionOf(phoned.ride.id)).version).toBe(1)
  expect((await call('POST', `/api/rides/${phoned.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: phoneNext.id,
    version: 1,
  })).status).toBe(200)

  expect((await call('POST', `/api/rides/${earlyRide.ride.id}/no-show`, world.admin, {})).status).toBe(200)
  expect((await versionOf(earlyRide.ride.id)).version).toBe(1)
  const earlySave = await call('POST', `/api/rides/${earlyRide.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: earlyNext.id,
    version: 1,
  })
  expect(earlySave.status).toBe(409)
  expect(await earlySave.text()).not.toContain('stale_save')

  expect((await call('POST', `/api/rides/${cancelled.ride.id}/cancel`, world.dispatcher, {})).status).toBe(200)
  expect((await versionOf(cancelled.ride.id)).version).toBe(1)
  const cancelSave = await call('POST', `/api/rides/${cancelled.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: cancelNext.id,
    version: 1,
  })
  expect(cancelSave.status).toBe(409)
  expect(await cancelSave.text()).toContain('ride_not_open')
  expect((await versionOf(cancelled.ride.id)).version).toBe(1)
})

it('a landing time leaves the version and the office save after it passes', async () => {
  const world = await office('hasg-ver-land')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112020' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9320AA'))
  const other = await createVehicle(world.dispatcher, vehicleBody('ZG9320BB'))
  const recorded = await createTransfer(world.dispatcher, transferBody(world, new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString()))
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 0,
  })).status).toBe(200)
  const landingAt = new Date(Date.now() - 30 * 60 * 1000).toISOString()
  expect((await call('POST', `/api/rides/${recorded.ride.id}/landing`, world.dispatcher, { landingAt })).status).toBe(200)
  expect(await versionOf(recorded.ride.id)).toMatchObject({ version: 1, data_changed_by: world.dispatcherId })
  expect((await call('POST', `/api/rides/${recorded.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: other.id,
    version: 1,
  })).status).toBe(200)
  expect((await versionOf(recorded.ride.id)).version).toBe(2)
})

it('a live flight status leaves the version and the office save after it passes', async () => {
  const world = await office('hasg-ver-flight')
  const driver = await createDriver(world.dispatcher, { ...driverBody, phone: '+385911112021' })
  const vehicle = await createVehicle(world.dispatcher, vehicleBody('ZG9321AA'))
  const other = await createVehicle(world.dispatcher, vehicleBody('ZG9321BB'))
  const airport = await createLocation(world.dispatcher, { name: 'Zračna luka Izmišljena', kind: 'airport', iata: 'ZZZ' })
  const pickup = new Date(Date.now() + 2 * 60 * 60 * 1000)
  const recorded = await createTransfer(world.dispatcher, {
    ...transferBody(world, pickup.toISOString()),
    startLocationId: airport.id,
    airportMark: true,
    flightNumber: 'OU 384',
  })
  expect((await call('POST', `/api/rides/${recorded.ride.id}/assign`, world.dispatcher, {
    driverId: driver.id,
    vehicleId: vehicle.id,
    version: 0,
  })).status).toBe(200)

  const logs = captureLogs('error')
  await withTenantFromSession(world.dispatcher, async ({ transaction }) => {
    await refreshFlightLandings({
      transaction,
      cycle: {
        at: new Date(),
        readable: true,
        arrivals: [{
          arrivalAirport: 'ZZZ',
          status: 'expected',
          expectedArrival: pickup,
          landedAt: null,
          designators: ['OU384'],
        }],
      },
      coveredAirports: ['ZZZ'],
      notices: {
        async notifyArrivalMoved() {},
        async notifyFlightWillNotArrive() {},
      },
      log: logs.logger,
    })
  })

  const stored = await ownerPool.query<{ expected_arrival_at: Date | null }>(
    `select expected_arrival_at from app.transfers where id = $1`,
    [recorded.transfer.id],
  )
  expect(stored.rows[0]?.expected_arrival_at).toBeInstanceOf(Date)
  expect(await versionOf(recorded.ride.id)).toMatchObject({ version: 1, data_changed_by: world.dispatcherId })
  expect((await call('POST', `/api/rides/${recorded.ride.id}/vehicle`, world.dispatcher, {
    vehicleId: other.id,
    version: 1,
  })).status).toBe(200)
  expect((await versionOf(recorded.ride.id)).version).toBe(2)
})
