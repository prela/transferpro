import type { H3Event } from 'h3'
import type { TenantRole } from '../../shared'
import { loadEnvFile } from 'node:process'
import { hashPassword } from 'better-auth/crypto'
import { sql } from 'drizzle-orm'
import { createApp, toWebHandler } from 'h3'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { createClient } from '../modules/clients'
import { archiveDriver, createDriver, updateDriver } from '../modules/drivers'
import { createLocation } from '../modules/locations'
import { createPartner } from '../modules/partners'
import { closeTenantRuntime, createTenant, handleAuthRequest, withTenantFromSession } from '../modules/tenancy'
import { clearLockedAdminStepFailure, failNextLockedAdminStep } from '../modules/tenancy/infrastructure/member-management'
import { acceptRideByPhone, assignRide, cancelRide, createTransfer, handOffRide, lockDepartingRides, markRideDone } from '../modules/transfers'
import { createVehicle } from '../modules/vehicles'
import getMembers from './members.get'
import deleteMember from './members/[userId].delete'
import patchMemberRole from './members/[userId]/role.patch'

/**
 * DELETE /api/members/:userId and PATCH /api/members/:userId/role.
 * A departing driver member's future Rides are released first (ADR-0068).
 * Bodies, refusals, and status codes stay as they were. `released` is how
 * many Rides moved.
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
const password = 'members-release-password'
const authPool = new pg.Pool({ connectionString: authDatabaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateDatabaseUrl })
const authUrl = required('BETTER_AUTH_URL')

const app = createApp()
app.use('/api/members', (event) => {
  const parts = memberPath(event)
  if (parts.length === 0 && event.method === 'GET')
    return getMembers(event)
  const userId = decodeURIComponent(parts[0] ?? '')
  event.context.params = { userId }
  if (parts.length === 2 && parts[1] === 'role' && event.method === 'PATCH')
    return patchMemberRole(event)
  if (parts.length === 1 && event.method === 'DELETE')
    return deleteMember(event)
  return new Response('Not Found', { status: 404 })
})
const callMembers = toWebHandler(app)

beforeAll(async () => {
  const owner = await ownerPool.connect()
  const auth = await authPool.connect()
  try {
    await owner.query('begin')
    await owner.query(`delete from app.tenant_settings where tenant_id::text in (
      select id from auth.organization where slug like 'mrel-%'
    )`)
    await owner.query('commit')
    await auth.query('begin')
    await auth.query(`delete from auth.session where user_id in (select id from auth."user" where email like 'mrel-%@example.test')`)
    await auth.query(`delete from auth.member where user_id in (select id from auth."user" where email like 'mrel-%@example.test')`)
    await auth.query(`delete from auth."user" where email like 'mrel-%@example.test'`)
    await auth.query(`delete from auth.organization where slug like 'mrel-%'`)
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

afterEach(() => {
  clearLockedAdminStepFailure()
})

afterAll(async () => {
  await closeTenantRuntime()
  await authPool.end()
  await ownerPool.end()
})

function memberPath(event: H3Event): string[] {
  const pathOnly = (event.path.split('?')[0] ?? '/').replace(/\/$/, '') || '/'
  const marker = '/api/members'
  const relative = pathOnly.includes(marker)
    ? pathOnly.slice(pathOnly.indexOf(marker) + marker.length)
    : pathOnly
  return relative.split('/').filter(part => part !== '')
}

let serial = 0

function nextSlug(label: string): string {
  serial += 1
  return `mrel-${label}-${serial}`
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

async function addMembership(tenantId: string, userId: string, role: TenantRole): Promise<void> {
  await authPool.query(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     values ($1, $2, $3, $4, now())`,
    [crypto.randomUUID(), tenantId, userId, role],
  )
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

function call(method: string, path: string, session?: Headers, body?: unknown) {
  const headers = new Headers(session)
  if (body !== undefined)
    headers.set('content-type', 'application/json')
  return callMembers(new Request(`http://localhost${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }))
}

function at(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()
}

interface Office {
  readonly slug: string
  readonly tenantId: string
  readonly adminUserId: string
  readonly admin: Headers
  readonly clientId: string
  readonly startId: string
  readonly endId: string
  readonly vehicleId: string
}

async function office(label: string, plate: string): Promise<Office> {
  const slug = nextSlug(label)
  const created = await createTenant({
    name: `Tenant ${slug}`,
    slug,
    adminEmail: `${slug}-admin@example.test`,
    adminName: 'Hana Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  const admin = await signIn(`${slug}-admin@example.test`)
  const client = await createClient(admin, { name: 'Agencija Mora', kind: 'agency' })
  const start = await createLocation(admin, { name: 'Zracna luka', kind: 'airport' })
  const end = await createLocation(admin, { name: 'Hotel Park', kind: 'hotel' })
  const vehicle = await createVehicle(admin, {
    registrationPlate: plate,
    kind: 'fixed',
    seatCount: 4,
    registrationExpiresOn: '2030-01-01',
    technicalInspectionExpiresOn: '2030-01-01',
    insuranceExpiresOn: '2030-01-01',
  })
  return {
    slug,
    tenantId: created.tenantId,
    adminUserId: created.adminUserId,
    admin,
    clientId: client.id,
    startId: start.id,
    endId: end.id,
    vehicleId: vehicle.id,
  }
}

async function book(world: Office, guestName: string, pickupAt: string): Promise<string> {
  const recorded = await createTransfer(world.admin, {
    externalId: crypto.randomUUID(),
    clientId: world.clientId,
    pickupAt,
    startLocationId: world.startId,
    endLocationId: world.endId,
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

async function versionOf(rideId: string): Promise<number> {
  const result = await ownerPool.query<{ version: number }>(
    `select t.version
     from app.transfers as t
     join app.rides as r on r.transfer_id = t.id and r.tenant_id = t.tenant_id
     where r.id = $1`,
    [rideId],
  )
  const version = result.rows[0]?.version
  if (version === undefined)
    throw new Error('missing transfer')
  return Number(version)
}

async function assign(world: Office, rideId: string, driverId: string): Promise<void> {
  await assignRide(world.admin, {
    rideId,
    driverId,
    vehicleId: world.vehicleId,
    version: await versionOf(rideId),
  })
}

interface RideRow {
  readonly state: string
  readonly driver_id: string | null
  readonly vehicle_id: string | null
  readonly must_accept: boolean | null
  readonly partner_id: string | null
  readonly version: number
}

async function rideRow(rideId: string): Promise<RideRow> {
  const result = await ownerPool.query<RideRow>(
    `select r.state, r.driver_id, r.vehicle_id, r.must_accept, r.partner_id, t.version
     from app.rides as r
     join app.transfers as t on t.id = r.transfer_id and t.tenant_id = r.tenant_id
     where r.id = $1`,
    [rideId],
  )
  const row = result.rows[0]
  if (!row)
    throw new Error('missing ride')
  return { ...row, version: Number(row.version) }
}

interface DriverRow {
  readonly member_user_id: string | null
  readonly email: string | null
  readonly archived: boolean
  readonly name: string
  readonly phone: string
}

async function driverRow(driverId: string): Promise<DriverRow> {
  const result = await ownerPool.query<DriverRow>(
    `select member_user_id, email, archived_at is not null as archived, name, phone
     from app.drivers where id = $1`,
    [driverId],
  )
  const row = result.rows[0]
  if (!row)
    throw new Error('missing driver')
  return row
}

async function noLongerYours(tenantId: string): Promise<string[]> {
  const result = await ownerPool.query<{ ride_id: string }>(
    `select ride_id::text as ride_id
     from app.mail_outbox
     where tenant_id = $1 and work_order_status = 'no_longer_yours'
     order by ride_id`,
    [tenantId],
  )
  return result.rows.map(row => row.ride_id)
}

async function clock(): Promise<Date> {
  const result = await ownerPool.query<{ t: Date }>('select clock_timestamp() as t')
  const t = result.rows[0]?.t
  if (!t)
    throw new Error('missing clock')
  return t
}

interface AuditRow {
  readonly action: string
  readonly actor_user_id: string
  readonly subject_user_id: string | null
  readonly data: Record<string, unknown>
  readonly occurred_at: Date
}

async function auditsSince(tenantId: string, since: Date): Promise<AuditRow[]> {
  const result = await ownerPool.query<AuditRow>(
    `select action::text as action, actor_user_id, subject_user_id, data, occurred_at
     from app.audit_entry
     where tenant_id = $1
       and occurred_at > $2
       and action::text in ('ride.cleared', 'driver.field_changed', 'member.removed', 'member.role_changed')
     order by occurred_at, id`,
    [tenantId, since],
  )
  return result.rows
}

function assertNoPersonalData(rows: readonly AuditRow[], forbidden: readonly string[]): void {
  const text = JSON.stringify(rows)
  for (const secret of forbidden)
    expect(text).not.toContain(secret)
}

async function memberRole(tenantId: string, userId: string): Promise<string | null> {
  const result = await authPool.query<{ role: string }>(
    'select role from auth.member where organization_id = $1 and user_id = $2',
    [tenantId, userId],
  )
  return result.rows[0]?.role ?? null
}

async function linkedDriver(world: Office, userId: string, name: string, phone: string): Promise<string> {
  const driver = await createDriver(world.admin, {
    name,
    kind: 'own',
    phone,
    drivingLicenceExpiresOn: '2030-01-01',
    transportLicenceExpiresOn: '2030-06-01',
    memberUserId: userId,
  })
  return driver.id
}

const clearedFields = ['state', 'driverId', 'vehicleId', 'mustAccept']

it('releases a departing driver\'s future rides and leaves the rest', async () => {
  const world = await office('remove', 'ZG6630AA')
  const email = `${world.slug}-driver@example.test`
  const driverUserId = await addMember(world.tenantId, email, 'Marko Vozac', 'driver')
  const driverId = await linkedDriver(world, driverUserId, 'Marko Vozac', '+385911663001')
  const loose = await createDriver(world.admin, {
    name: 'Neven Bez',
    kind: 'own',
    phone: '+385911663002',
    drivingLicenceExpiresOn: '2030-01-01',
    transportLicenceExpiresOn: '2030-06-01',
  })
  const futureAssigned = await book(world, 'Gost Dodijeljen', at(48))
  const futureAccepted = await book(world, 'Gost Prihvacen', at(72))
  const past = await book(world, 'Gost Prosli', at(-2))
  const finished = await book(world, 'Gost Gotov', at(96))
  const cancelled = await book(world, 'Gost Otkazan', at(120))
  const handed = await book(world, 'Gost Predan', at(144))
  const untouched = await book(world, 'Gost Tudji', at(168))
  await assign(world, futureAssigned, driverId)
  await assign(world, past, driverId)
  await assign(world, finished, driverId)
  await markRideDone(world.admin, finished, {})
  await assign(world, cancelled, driverId)
  await cancelRide(world.admin, cancelled, {})
  await updateDriver(world.admin, driverId, { mustAccept: true })
  await assign(world, futureAccepted, driverId)
  await acceptRideByPhone(world.admin, futureAccepted, { driverId })
  await assign(world, handed, driverId)
  const partner = await createPartner(world.admin, { name: 'Mora Release' })
  await handOffRide(world.admin, handed, { partnerId: partner.id, version: await versionOf(handed) })
  await assign(world, untouched, loose.id)

  const kept = {
    past: await rideRow(past),
    finished: await rideRow(finished),
    cancelled: await rideRow(cancelled),
    handed: await rideRow(handed),
    untouched: await rideRow(untouched),
  }
  const assignedBefore = await rideRow(futureAssigned)
  const acceptedBefore = await rideRow(futureAccepted)
  const mailBefore = await noLongerYours(world.tenantId)
  const since = await clock()

  const removed = await call('DELETE', `/api/members/${driverUserId}`, world.admin)
  expect(removed.status).toBe(200)
  expect(await removed.json()).toEqual({ removed: true, released: 2 })

  expect(await rideRow(futureAssigned)).toEqual({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
    partner_id: null,
    version: assignedBefore.version + 1,
  })
  expect(await rideRow(futureAccepted)).toEqual({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
    partner_id: null,
    version: acceptedBefore.version + 1,
  })
  expect(await rideRow(past)).toEqual(kept.past)
  expect(await rideRow(finished)).toEqual(kept.finished)
  expect(await rideRow(cancelled)).toEqual(kept.cancelled)
  expect(await rideRow(handed)).toEqual(kept.handed)
  expect(await rideRow(untouched)).toEqual(kept.untouched)
  expect(await driverRow(loose.id)).toMatchObject({ member_user_id: null })
  expect(await driverRow(driverId)).toMatchObject({
    member_user_id: null,
    email: null,
    archived: false,
  })
  expect(await noLongerYours(world.tenantId)).toEqual(mailBefore)
  expect(await memberRole(world.tenantId, driverUserId)).toBeNull()

  const written = await auditsSince(world.tenantId, since)
  // One transaction shares occurred_at. The log breaks that tie by id, not
  // by insert order. The member entry is the later transaction.
  const releaseRows = written.filter(row => row.action !== 'member.removed')
  const memberRow = written.find(row => row.action === 'member.removed')
  expect(releaseRows.map(row => row.action).sort()).toEqual([
    'driver.field_changed',
    'driver.field_changed',
    'ride.cleared',
    'ride.cleared',
  ])
  expect(releaseRows).toEqual(expect.arrayContaining([
    expect.objectContaining({
      actor_user_id: world.adminUserId,
      subject_user_id: null,
      data: { rideId: futureAssigned, driverId, vehicleId: world.vehicleId, fields: clearedFields },
    }),
    expect.objectContaining({
      actor_user_id: world.adminUserId,
      subject_user_id: null,
      data: { rideId: futureAccepted, driverId, vehicleId: world.vehicleId, fields: clearedFields },
    }),
    expect.objectContaining({
      actor_user_id: world.adminUserId,
      subject_user_id: null,
      data: { driverId, field: 'email' },
    }),
    expect.objectContaining({
      actor_user_id: world.adminUserId,
      subject_user_id: null,
      data: { driverId, field: 'memberUserId' },
    }),
  ]))
  expect(memberRow).toMatchObject({
    actor_user_id: world.adminUserId,
    subject_user_id: driverUserId,
    data: { role: 'driver' },
  })
  expect(memberRow && releaseRows.every(row => memberRow.occurred_at > row.occurred_at)).toBe(true)
  assertNoPersonalData(written, [email, '+385911663001', 'Marko Vozac', 'Gost Dodijeljen', 'Gost Prihvacen'])
}, 60_000)

it('removes a driver member who has no Driver, and does not touch an unlinked Driver', async () => {
  const world = await office('nolink', 'ZG6631AA')
  const userId = await addMember(world.tenantId, `${world.slug}-plain@example.test`, 'Iva Plain', 'driver')
  const loose = await createDriver(world.admin, {
    name: 'Neven Bez',
    kind: 'own',
    phone: '+385911663011',
    drivingLicenceExpiresOn: '2030-01-01',
    transportLicenceExpiresOn: '2030-06-01',
  })
  const rideId = await book(world, 'Gost Slobodan', at(48))
  await assign(world, rideId, loose.id)
  const before = await rideRow(rideId)
  const since = await clock()

  const removed = await call('DELETE', `/api/members/${userId}`, world.admin)
  expect(removed.status).toBe(200)
  expect(await removed.json()).toEqual({ removed: true, released: 0 })
  expect(await rideRow(rideId)).toEqual(before)
  expect(await driverRow(loose.id)).toMatchObject({ member_user_id: null })
  expect(await auditsSince(world.tenantId, since)).toEqual([
    expect.objectContaining({ action: 'member.removed', actor_user_id: world.adminUserId, subject_user_id: userId }),
  ])
}, 60_000)

it('changes a driver member who has no Driver, and does not touch an unlinked Driver', async () => {
  const world = await office('nolink-role', 'ZG6641AA')
  const userId = await addMember(world.tenantId, `${world.slug}-plain@example.test`, 'Ivo Plain', 'driver')
  const loose = await createDriver(world.admin, {
    name: 'Neven Bez',
    kind: 'own',
    phone: '+385911663411',
    drivingLicenceExpiresOn: '2030-01-01',
    transportLicenceExpiresOn: '2030-06-01',
  })
  const rideId = await book(world, 'Gost Slobodan', at(48))
  await assign(world, rideId, loose.id)
  const before = await rideRow(rideId)

  const changed = await call('PATCH', `/api/members/${userId}/role`, world.admin, { role: 'dispatcher' })
  expect(changed.status).toBe(200)
  expect(await changed.json()).toEqual({ changed: true, released: 0 })
  expect(await rideRow(rideId)).toEqual(before)
  expect(await driverRow(loose.id)).toMatchObject({ member_user_id: null })
  expect(await noLongerYours(world.tenantId)).toEqual([])
  expect(await memberRole(world.tenantId, userId)).toBe('dispatcher')
}, 60_000)

it('keeps a Ride whose pickup equals the transaction instant', async () => {
  const world = await office('equal', 'ZG6640AA')
  const userId = await addMember(world.tenantId, `${world.slug}-equal@example.test`, 'Eva Isti', 'driver')
  const driverId = await linkedDriver(world, userId, 'Eva Isti', '+385911663401')
  const rideId = await book(world, 'Gost Isti', at(48))
  await assign(world, rideId, driverId)

  // Same transaction as the comparison, so the pickup is that instant
  // and not a moment earlier. `>` leaves it out. `>=` would return it.
  const ahead = await withTenantFromSession(world.admin, async ({ actor, transaction }) => {
    await transaction.execute(sql`
      update app.transfers as t
      set pickup_at = transaction_timestamp()
      from app.rides as r
      where r.id = ${rideId}
        and r.transfer_id = t.id
        and r.tenant_id = t.tenant_id
    `)
    return lockDepartingRides(transaction, actor, driverId)
  }, { expectedTenantId: world.tenantId })
  expect(ahead.map(ride => ride.id)).not.toContain(rideId)

  const before = await rideRow(rideId)
  const removed = await call('DELETE', `/api/members/${userId}`, world.admin)
  expect(removed.status).toBe(200)
  expect(await removed.json()).toEqual({ removed: true, released: 0 })
  expect(await rideRow(rideId)).toEqual(before)
  expect(await memberRole(world.tenantId, userId)).toBeNull()
}, 60_000)

it('releases an archived Driver the same way, and still removes the member', async () => {
  const world = await office('archived', 'ZG6632AA')
  const email = `${world.slug}-arch@example.test`
  const userId = await addMember(world.tenantId, email, 'Ana Arhiva', 'driver')
  const driverId = await linkedDriver(world, userId, 'Ana Arhiva', '+385911663021')
  const rideId = await book(world, 'Gost Arhiva', at(48))
  await assign(world, rideId, driverId)
  await archiveDriver(world.admin, driverId)
  const before = await rideRow(rideId)

  const removed = await call('DELETE', `/api/members/${userId}`, world.admin)
  expect(removed.status).toBe(200)
  expect(await removed.json()).toEqual({ removed: true, released: 1 })
  expect(await rideRow(rideId)).toMatchObject({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    version: before.version + 1,
  })
  expect(await driverRow(driverId)).toMatchObject({
    member_user_id: null,
    email: null,
    archived: true,
  })
}, 60_000)

it('changes a driver to dispatcher, keeps the email, and records no longer yours', async () => {
  const world = await office('role', 'ZG6633AA')
  const email = `${world.slug}-role@example.test`
  const userId = await addMember(world.tenantId, email, 'Dora Uloga', 'driver')
  const driverId = await linkedDriver(world, userId, 'Dora Uloga', '+385911663031')
  const future = await book(world, 'Gost Uloga', at(48))
  const past = await book(world, 'Gost Stari', at(-2))
  await assign(world, future, driverId)
  await assign(world, past, driverId)
  const pastBefore = await rideRow(past)
  const futureBefore = await rideRow(future)
  const since = await clock()

  const changed = await call('PATCH', `/api/members/${userId}/role`, world.admin, { role: 'dispatcher' })
  expect(changed.status).toBe(200)
  expect(await changed.json()).toEqual({ changed: true, released: 1 })
  expect(await rideRow(future)).toEqual({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    must_accept: null,
    partner_id: null,
    version: futureBefore.version + 1,
  })
  expect(await rideRow(past)).toEqual(pastBefore)
  const driver = await driverRow(driverId)
  expect(driver.member_user_id).toBeNull()
  expect(driver.email).toBe(email)
  expect(driver.archived).toBe(false)
  expect(await noLongerYours(world.tenantId)).toEqual([future])
  expect(await memberRole(world.tenantId, userId)).toBe('dispatcher')

  const written = await auditsSince(world.tenantId, since)
  const releaseRows = written.filter(row => row.action !== 'member.role_changed')
  const memberRow = written.find(row => row.action === 'member.role_changed')
  expect(releaseRows.map(row => row.action).sort()).toEqual(['driver.field_changed', 'ride.cleared'])
  expect(releaseRows).toEqual(expect.arrayContaining([
    expect.objectContaining({
      data: { rideId: future, driverId, vehicleId: world.vehicleId, fields: clearedFields },
    }),
    expect.objectContaining({ data: { driverId, field: 'memberUserId' } }),
  ]))
  expect(memberRow).toMatchObject({
    actor_user_id: world.adminUserId,
    subject_user_id: userId,
    data: { from: 'driver', to: 'dispatcher' },
  })
  expect(memberRow && releaseRows.every(row => memberRow.occurred_at > row.occurred_at)).toBe(true)
  assertNoPersonalData(written, [email, '+385911663031', 'Dora Uloga', 'Gost Uloga'])
}, 60_000)

it('changes a driver to admin and releases the same way', async () => {
  const world = await office('admin-role', 'ZG6634AA')
  const userId = await addMember(world.tenantId, `${world.slug}-to-admin@example.test`, 'Ema Admin', 'driver')
  const driverId = await linkedDriver(world, userId, 'Ema Admin', '+385911663041')
  const rideId = await book(world, 'Gost Admin', at(48))
  await assign(world, rideId, driverId)
  const email = (await driverRow(driverId)).email

  const changed = await call('PATCH', `/api/members/${userId}/role`, world.admin, { role: 'admin' })
  expect(changed.status).toBe(200)
  expect(await changed.json()).toEqual({ changed: true, released: 1 })
  expect(await rideRow(rideId)).toMatchObject({ state: 'unassigned', driver_id: null, vehicle_id: null })
  expect(await driverRow(driverId)).toMatchObject({ member_user_id: null, email })
  expect(await noLongerYours(world.tenantId)).toEqual([rideId])
  expect(await memberRole(world.tenantId, userId)).toBe('admin')
}, 60_000)

it('does not release when the role stays driver or the member is not a driver', async () => {
  const world = await office('keep', 'ZG6635AA')
  const driverUserId = await addMember(world.tenantId, `${world.slug}-stay@example.test`, 'Stay Driver', 'driver')
  const dispatcherId = await addMember(world.tenantId, `${world.slug}-disp@example.test`, 'Dino Dispatcher', 'dispatcher')
  const driverId = await linkedDriver(world, driverUserId, 'Stay Driver', '+385911663051')
  const rideId = await book(world, 'Gost Ostaje', at(48))
  await assign(world, rideId, driverId)
  const before = await rideRow(rideId)
  const linked = await driverRow(driverId)

  const same = await call('PATCH', `/api/members/${driverUserId}/role`, world.admin, { role: 'driver' })
  expect(same.status).toBe(200)
  expect(await same.json()).toEqual({ changed: true, released: 0 })
  expect(await rideRow(rideId)).toEqual(before)
  expect(await driverRow(driverId)).toEqual(linked)
  expect(await noLongerYours(world.tenantId)).toEqual([])
  expect(await memberRole(world.tenantId, driverUserId)).toBe('driver')

  const promoted = await call('PATCH', `/api/members/${dispatcherId}/role`, world.admin, { role: 'admin' })
  expect(promoted.status).toBe(200)
  expect(await promoted.json()).toEqual({ changed: true, released: 0 })
  expect(await rideRow(rideId)).toEqual(before)
}, 60_000)

it('a refused request releases nothing', async () => {
  const world = await office('refuse', 'ZG6636AA')
  const dispatcherId = await addMember(world.tenantId, `${world.slug}-disp@example.test`, 'Dino Dispatcher', 'dispatcher')
  const driverUserId = await addMember(world.tenantId, `${world.slug}-drv@example.test`, 'Drago Driver', 'driver')
  const driverId = await linkedDriver(world, driverUserId, 'Drago Driver', '+385911663061')
  const rideId = await book(world, 'Gost Ceka', at(48))
  await assign(world, rideId, driverId)
  const before = await rideRow(rideId)
  const linked = await driverRow(driverId)
  const dispatcher = await signIn(`${world.slug}-disp@example.test`)

  const role = await call('PATCH', `/api/members/${driverUserId}/role`, dispatcher, { role: 'dispatcher' })
  expect(role.status).toBe(403)
  const removed = await call('DELETE', `/api/members/${driverUserId}`, dispatcher)
  expect(removed.status).toBe(403)
  expect(await removed.text()).not.toContain(`${world.slug}-drv@example.test`)

  const self = await call('DELETE', `/api/members/${world.adminUserId}`, world.admin)
  expect(self.status).toBe(409)
  const bad = await call('PATCH', `/api/members/${driverUserId}/role`, world.admin, { role: 'owner' })
  expect(bad.status).toBe(400)
  const signedOut = await call('DELETE', `/api/members/${driverUserId}`)
  expect(signedOut.status).toBe(401)

  expect(await rideRow(rideId)).toEqual(before)
  expect(await driverRow(driverId)).toEqual(linked)
  expect(await noLongerYours(world.tenantId)).toEqual([])
  expect(await memberRole(world.tenantId, driverUserId)).toBe('driver')
  expect(await memberRole(world.tenantId, dispatcherId)).toBe('dispatcher')
  expect(await memberRole(world.tenantId, world.adminUserId)).toBe('admin')
}, 60_000)

it('keeps the release when the auth step fails, and a repeat finishes without releasing again', async () => {
  const world = await office('retry-remove', 'ZG6637AA')
  const email = `${world.slug}-retry@example.test`
  const userId = await addMember(world.tenantId, email, 'Roko Ponovo', 'driver')
  const driverId = await linkedDriver(world, userId, 'Roko Ponovo', '+385911663071')
  const rideId = await book(world, 'Gost Ponovo', at(48))
  await assign(world, rideId, driverId)
  const before = await rideRow(rideId)
  const since = await clock()
  failNextLockedAdminStep()

  const failed = await call('DELETE', `/api/members/${userId}`, world.admin)
  expect(failed.status).toBe(500)
  expect(await rideRow(rideId)).toMatchObject({
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
    version: before.version + 1,
  })
  expect(await driverRow(driverId)).toMatchObject({ member_user_id: null, email: null })
  expect(await noLongerYours(world.tenantId)).toEqual([])
  expect(await memberRole(world.tenantId, userId)).toBe('driver')

  const again = await call('DELETE', `/api/members/${userId}`, world.admin)
  expect(again.status).toBe(200)
  expect(await again.json()).toEqual({ removed: true, released: 0 })
  expect(await memberRole(world.tenantId, userId)).toBeNull()
  const written = await auditsSince(world.tenantId, since)
  const memberRow = written.find(row => row.action === 'member.removed')
  expect(written.filter(row => row.action === 'ride.cleared')).toHaveLength(1)
  expect(written.filter(row => row.action === 'driver.field_changed')).toHaveLength(2)
  expect(memberRow).toMatchObject({ subject_user_id: userId, data: { role: 'driver' } })
  expect(memberRow && written.filter(row => row !== memberRow).every(row => memberRow.occurred_at > row.occurred_at)).toBe(true)
}, 60_000)

it('keeps a role-change release when the auth step fails, and a repeat sends nothing more', async () => {
  const world = await office('retry-role', 'ZG6638AA')
  const email = `${world.slug}-retry-role@example.test`
  const userId = await addMember(world.tenantId, email, 'Tea Ponovo', 'driver')
  const driverId = await linkedDriver(world, userId, 'Tea Ponovo', '+385911663081')
  const rideId = await book(world, 'Gost Tea', at(48))
  await assign(world, rideId, driverId)
  failNextLockedAdminStep()

  const failed = await call('PATCH', `/api/members/${userId}/role`, world.admin, { role: 'dispatcher' })
  expect(failed.status).toBe(500)
  expect(await rideRow(rideId)).toMatchObject({ state: 'unassigned', driver_id: null })
  expect(await driverRow(driverId)).toMatchObject({ member_user_id: null, email })
  expect(await noLongerYours(world.tenantId)).toEqual([rideId])
  expect(await memberRole(world.tenantId, userId)).toBe('driver')

  const again = await call('PATCH', `/api/members/${userId}/role`, world.admin, { role: 'dispatcher' })
  expect(again.status).toBe(200)
  expect(await again.json()).toEqual({ changed: true, released: 0 })
  expect(await memberRole(world.tenantId, userId)).toBe('dispatcher')
  expect(await noLongerYours(world.tenantId)).toEqual([rideId])
  expect(await driverRow(driverId)).toMatchObject({ email })
}, 60_000)

it('removing a person in Tenant A leaves their Driver and Rides in Tenant B, and another Tenant\'s member is 404', async () => {
  const tenantA = await office('iso-a', 'ZG6639AA')
  const tenantB = await office('iso-b', 'ZG6639BB')
  const email = `${tenantA.slug}-shared@example.test`
  const shared = await addMember(tenantA.tenantId, email, 'Sara Dva', 'driver')
  await addMembership(tenantB.tenantId, shared, 'driver')
  const driverA = await linkedDriver(tenantA, shared, 'Sara Dva', '+385911663091')
  const driverB = await linkedDriver(tenantB, shared, 'Sara Dva', '+385911663092')
  const rideA = await book(tenantA, 'Gost A', at(48))
  const rideB = await book(tenantB, 'Gost B', at(48))
  await assign(tenantA, rideA, driverA)
  await assign(tenantB, rideB, driverB)
  const beforeB = await rideRow(rideB)
  const driverBeforeB = await driverRow(driverB)

  const stranger = await addMember(tenantB.tenantId, `${tenantB.slug}-only@example.test`, 'Only Bee', 'driver')
  const strangerDriver = await linkedDriver(tenantB, stranger, 'Only Bee', '+385911663093')
  const strangerRide = await book(tenantB, 'Gost Tudji B', at(50))
  await assign(tenantB, strangerRide, strangerDriver)
  const strangerRideBefore = await rideRow(strangerRide)
  const strangerDriverBefore = await driverRow(strangerDriver)

  const removed = await call('DELETE', `/api/members/${shared}`, tenantA.admin)
  expect(removed.status).toBe(200)
  expect(await removed.json()).toEqual({ removed: true, released: 1 })
  expect(await rideRow(rideA)).toMatchObject({ state: 'unassigned', driver_id: null })
  expect(await driverRow(driverA)).toMatchObject({ member_user_id: null, email: null })
  expect(await rideRow(rideB)).toEqual(beforeB)
  expect(await driverRow(driverB)).toEqual(driverBeforeB)
  expect(await memberRole(tenantB.tenantId, shared)).toBe('driver')
  expect(await memberRole(tenantA.tenantId, shared)).toBeNull()

  const missing = await call('DELETE', `/api/members/${stranger}`, tenantA.admin)
  expect(missing.status).toBe(404)
  expect(await missing.text()).not.toContain(`${tenantB.slug}-only@example.test`)
  expect(await rideRow(strangerRide)).toEqual(strangerRideBefore)
  expect(await driverRow(strangerDriver)).toEqual(strangerDriverBefore)
  expect(await memberRole(tenantB.tenantId, stranger)).toBe('driver')
}, 60_000)
