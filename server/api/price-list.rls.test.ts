import type { TenantRole } from '../../shared'
import { loadEnvFile } from 'node:process'
import { hashPassword } from 'better-auth/crypto'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { createApp, toWebHandler } from 'h3'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { z } from 'zod'
import { openTenantSession } from '../core/index'
import { closeTenantRuntime, createTenant, handleAuthRequest } from '../modules/tenancy'
import getPriceLookup from './price-lookup.get'
import getPriceRows from './price-rows.get'
import postPriceRow from './price-rows.post'
import patchPriceRow from './price-rows/[id].patch'
import archivePriceRow from './price-rows/[id]/archive.post'
import getPriceZones from './price-zones.get'
import postPriceZone from './price-zones.post'
import patchPriceZone from './price-zones/[id].patch'
import postPriceZoneLocation from './price-zones/[id]/locations.post'
import movePriceZoneLocation from './price-zones/[id]/locations/[locationId]/move.post'
import removePriceZoneLocation from './price-zones/[id]/locations/[locationId]/remove.post'
import getVehicleClasses from './vehicle-classes.get'
import postVehicleClass from './vehicle-classes.post'
import patchVehicleClass from './vehicle-classes/[id].patch'
import archiveVehicleClass from './vehicle-classes/[id]/archive.post'

/**
 * The price-list routes. An invalid body is answered before a session
 * exists. The role cases use a real sign-in. A Driver is refused on
 * every route. A Dispatcher reads and looks up, and cannot write.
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
const password = 'price-list-http-password'
const authPool = new pg.Pool({ connectionString: authDatabaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateDatabaseUrl })
const appPool = new pg.Pool({ connectionString: required('DATABASE_URL') })
const appDb = drizzle(appPool)
const authUrl = required('BETTER_AUTH_URL')

const app = createApp()
app.use('/api/vehicle-classes', (event) => {
  const rest = routeRest(event.path)
  if (rest === '')
    return event.method === 'POST' ? postVehicleClass(event) : getVehicleClasses(event)
  const [id, action] = rest.split('/')
  event.context.params = { id: id ?? '' }
  if (action === 'archive')
    return archiveVehicleClass(event)
  return patchVehicleClass(event)
})
app.use('/api/price-zones', (event) => {
  const rest = routeRest(event.path)
  if (rest === '')
    return event.method === 'POST' ? postPriceZone(event) : getPriceZones(event)
  const [id, locations, locationId, action] = rest.split('/')
  event.context.params = { id: id ?? '', locationId: locationId ?? '' }
  if (locations === 'locations' && action === 'move')
    return movePriceZoneLocation(event)
  if (locations === 'locations' && action === 'remove')
    return removePriceZoneLocation(event)
  if (locations === 'locations')
    return postPriceZoneLocation(event)
  return patchPriceZone(event)
})
app.use('/api/price-rows', (event) => {
  const rest = routeRest(event.path)
  if (rest === '')
    return event.method === 'POST' ? postPriceRow(event) : getPriceRows(event)
  const [id, action] = rest.split('/')
  event.context.params = { id: id ?? '' }
  if (action === 'archive')
    return archivePriceRow(event)
  return patchPriceRow(event)
})
app.use('/api/price-lookup', event => getPriceLookup(event))
const callPriceList = toWebHandler(app)

function routeRest(path: string): string {
  const pathOnly = path.split('?')[0] ?? '/'
  return pathOnly === '/' ? '' : decodeURIComponent(pathOnly.slice(1))
}

beforeAll(async () => {
  const owner = await ownerPool.connect()
  const auth = await authPool.connect()
  try {
    await owner.query('begin')
    await owner.query(`delete from app.price_zone_membership where tenant_id::text in (
      select id from auth.organization where slug like 'plt-%'
    )`)
    await owner.query(`delete from app.price_rows where tenant_id::text in (
      select id from auth.organization where slug like 'plt-%'
    )`)
    await owner.query(`delete from app.price_zones where tenant_id::text in (
      select id from auth.organization where slug like 'plt-%'
    )`)
    await owner.query(`delete from app.vehicle_classes where tenant_id::text in (
      select id from auth.organization where slug like 'plt-%'
    )`)
    await owner.query(`delete from app.locations where tenant_id::text in (
      select id from auth.organization where slug like 'plt-%'
    )`)
    await owner.query(`delete from app.tenant_settings where tenant_id::text in (
      select id from auth.organization where slug like 'plt-%'
    )`)
    await owner.query('commit')
    await auth.query('begin')
    await auth.query(`delete from auth.session where user_id in (select id from auth."user" where email like 'plt-%@example.test')`)
    await auth.query(`delete from auth.member where user_id in (select id from auth."user" where email like 'plt-%@example.test')`)
    await auth.query(`delete from auth."user" where email like 'plt-%@example.test'`)
    await auth.query(`delete from auth.organization where slug like 'plt-%'`)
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
  await appPool.end()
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

async function addMember(tenantId: string, emailAddress: string, name: string, role: TenantRole): Promise<void> {
  const userId = crypto.randomUUID()
  await authPool.query(
    `insert into auth."user" (id, name, email, email_verified, created_at, updated_at)
     values ($1, $2, $3, true, now(), now())`,
    [userId, name, emailAddress],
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
}

async function signIn(emailAddress: string): Promise<Headers> {
  const response = await handleAuthRequest(new Request(new URL('/api/auth/sign-in/email', authUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: emailAddress, password }),
  }))
  if (!response.ok)
    throw new Error(`sign-in status ${response.status}`)
  return new Headers({ cookie: response.headers.getSetCookie().map(part => part.split(';')[0]).join('; ') })
}

function call(method: string, path: string, session?: Headers, body?: unknown) {
  const headers = new Headers(session)
  if (body !== undefined)
    headers.set('content-type', 'application/json')
  return callPriceList(new Request(`http://localhost${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }))
}

async function insertLocation(tenantId: string, name: string): Promise<string> {
  let id = ''
  await appDb.transaction(async (transaction) => {
    await openTenantSession(transaction, { tenantId }, async () => {
      const selected = z.object({ rows: z.array(z.object({ id: z.uuid() })) }).parse(await transaction.execute(sql`
        insert into app.locations (name, kind)
        values (${name}, 'hotel')
        returning id
      `))
      const row = selected.rows[0]
      if (!row)
        throw new Error('location insert returned no row')
      id = row.id
    })
  })
  return id
}

async function auditRows(tenantId: string) {
  const result = await ownerPool.query<{ action: string, data: unknown }>(
    `select action, data
     from app.audit_entry
     where tenant_id = $1
       and action::text in (
         'vehicle_class.created', 'vehicle_class.renamed', 'vehicle_class.archived',
         'price_zone.created', 'price_zone.renamed', 'price_zone.location_added', 'price_zone.location_removed',
         'price_row.created', 'price_row.changed', 'price_row.archived'
       )
     order by occurred_at, action`,
    [tenantId],
  )
  return result.rows
}

it('answers 400 for a bad body before a session exists, and 401 with no session', async () => {
  const blank = await call('POST', '/api/vehicle-classes', undefined, { name: '   ' })
  expect(blank.status).toBe(400)
  expect(await blank.text()).not.toContain('Estate')
  expect((await call('POST', '/api/vehicle-classes', undefined, { name: 'Estate', seatCount: 4 })).status).toBe(400)
  expect((await call('POST', '/api/price-rows', undefined, {
    fromZoneId: '11111111-1111-4111-8111-111111111111',
    toZoneId: '22222222-2222-4222-8222-222222222222',
    vehicleClassId: '33333333-3333-4333-8333-333333333333',
    amount: '0.00',
  })).status).toBe(400)
  expect((await call('POST', '/api/price-rows', undefined, {
    fromZoneId: '11111111-1111-4111-8111-111111111111',
    toZoneId: '22222222-2222-4222-8222-222222222222',
    vehicleClassId: '33333333-3333-4333-8333-333333333333',
    amount: '40.00',
    currency: 'USD',
  })).status).toBe(400)
  expect((await call('PATCH', '/api/vehicle-classes/not-a-uuid', undefined, { name: 'Van' })).status).toBe(400)
  expect((await call('GET', '/api/vehicle-classes?includeArchived=1')).status).toBe(400)
  expect((await call('GET', '/api/price-lookup?startLocationId=not-a-uuid')).status).toBe(400)
  expect((await call('GET', '/api/vehicle-classes')).status).toBe(401)
  expect((await call('POST', '/api/vehicle-classes', undefined, { name: 'Estate' })).status).toBe(401)
  expect((await call('GET', '/api/price-lookup?startLocationId=77777777-7777-4777-8777-777777777777&endLocationId=88888888-8888-4888-8888-888888888888')).status).toBe(401)
})

it('an admin writes, a dispatcher reads and looks up, and a driver is refused', async () => {
  const created = await tenant('plt-roles', 'Hana Admin')
  await addMember(created.tenantId, 'plt-roles-dispatcher@example.test', 'Dino Dispatcher', 'dispatcher')
  await addMember(created.tenantId, 'plt-roles-driver@example.test', 'Drago Driver', 'driver')
  const admin = await signIn('plt-roles-admin@example.test')
  const dispatcher = await signIn('plt-roles-dispatcher@example.test')
  const driver = await signIn('plt-roles-driver@example.test')

  expect((await call('GET', '/api/vehicle-classes', driver)).status).toBe(403)
  expect((await call('POST', '/api/vehicle-classes', driver, { name: 'Hidden' })).status).toBe(403)
  expect((await call('GET', '/api/price-zones', driver)).status).toBe(403)
  expect((await call('GET', '/api/price-rows', driver)).status).toBe(403)
  expect((await call('GET', '/api/price-lookup?startLocationId=77777777-7777-4777-8777-777777777777&endLocationId=88888888-8888-4888-8888-888888888888', driver)).status).toBe(403)
  expect((await call('POST', '/api/vehicle-classes', dispatcher, { name: 'Hidden' })).status).toBe(403)
  expect((await call('POST', '/api/price-zones', dispatcher, { name: 'Hidden' })).status).toBe(403)
  expect((await call('POST', '/api/price-rows', dispatcher, {
    fromZoneId: '11111111-1111-4111-8111-111111111111',
    toZoneId: '22222222-2222-4222-8222-222222222222',
    vehicleClassId: '33333333-3333-4333-8333-333333333333',
    amount: '40.00',
  })).status).toBe(403)

  const vehicleClass = await call('POST', '/api/vehicle-classes', admin, { name: '  Estate  ' })
  expect(vehicleClass.status).toBe(200)
  const vehicleClassRow = await vehicleClass.json() as { id: string, name: string, archivedAt: null }
  expect(vehicleClassRow).toMatchObject({ name: 'Estate', archivedAt: null })

  const taken = await call('POST', '/api/vehicle-classes', admin, { name: 'estate' })
  expect(taken.status).toBe(409)
  const takenText = await taken.text()
  expect(takenText).not.toContain('estate')
  expect(JSON.parse(takenText)).toMatchObject({ data: { code: 'vehicle_class_name_taken' } })

  const airport = await call('POST', '/api/price-zones', admin, { name: 'Airport' })
  const town = await call('POST', '/api/price-zones', admin, { name: 'Town' })
  expect(airport.status).toBe(200)
  expect(town.status).toBe(200)
  const airportRow = await airport.json() as { id: string }
  const townRow = await town.json() as { id: string }

  const start = await insertLocation(created.tenantId, 'Hotel Start')
  const end = await insertLocation(created.tenantId, 'Hotel End')
  const added = await call('POST', `/api/price-zones/${airportRow.id}/locations`, admin, { locationId: start })
  expect(added.status).toBe(200)
  expect((await added.json()).locationIds).toEqual([start])
  const moved = await call('POST', `/api/price-zones/${airportRow.id}/locations/${start}/move`, admin, { zoneId: townRow.id })
  expect(moved.status).toBe(200)
  expect((await moved.json()).locationIds).toEqual([start])
  const back = await call('POST', `/api/price-zones/${townRow.id}/locations/${start}/move`, admin, { zoneId: airportRow.id })
  expect(back.status).toBe(200)
  const ended = await call('POST', `/api/price-zones/${townRow.id}/locations`, admin, { locationId: end })
  expect(ended.status).toBe(200)

  const row = await call('POST', '/api/price-rows', admin, {
    fromZoneId: airportRow.id,
    toZoneId: townRow.id,
    vehicleClassId: vehicleClassRow.id,
    amount: ' 40.00 ',
  })
  expect(row.status).toBe(200)
  const priceRow = await row.json() as { id: string, amount: string, currency: string }
  expect(priceRow).toMatchObject({ amount: '40.00', currency: 'EUR', archivedAt: null })

  const lookup = await call('GET', `/api/price-lookup?startLocationId=${start}&endLocationId=${end}&vehicleClassId=${vehicleClassRow.id}`, dispatcher)
  expect(lookup.status).toBe(200)
  expect(await lookup.json()).toMatchObject({ amount: '40.00', currency: 'EUR', direction: 'direct', reason: null })

  const reverse = await call('GET', `/api/price-lookup?startLocationId=${end}&endLocationId=${start}&vehicleClassId=${vehicleClassRow.id}`, admin)
  expect(await reverse.json()).toMatchObject({ amount: '40.00', direction: 'reverse', reason: null })

  const sameZone = await call('POST', '/api/price-rows', admin, {
    fromZoneId: airportRow.id,
    toZoneId: airportRow.id,
    vehicleClassId: vehicleClassRow.id,
    amount: '15.00',
  })
  expect(sameZone.status).toBe(200)
  const same = await call('GET', `/api/price-lookup?startLocationId=${start}&endLocationId=${start}&vehicleClassId=${vehicleClassRow.id}`, dispatcher)
  expect(await same.json()).toMatchObject({ amount: '15.00', direction: 'direct', reason: null })

  const listed = await call('GET', '/api/vehicle-classes', dispatcher)
  expect(listed.status).toBe(200)
  expect(await listed.json()).toEqual({ vehicleClasses: [expect.objectContaining({ id: vehicleClassRow.id, name: 'Estate' })] })

  const archived = await call('POST', `/api/vehicle-classes/${vehicleClassRow.id}/archive`, admin)
  expect(archived.status).toBe(200)
  const again = await call('POST', `/api/vehicle-classes/${vehicleClassRow.id}/archive`, admin)
  expect(again.status).toBe(200)
  const missed = await call('GET', `/api/price-lookup?startLocationId=${start}&endLocationId=${end}&vehicleClassId=${vehicleClassRow.id}`, dispatcher)
  expect(await missed.json()).toMatchObject({ amount: null, direction: null, reason: 'no_row' })

  const noClass = await call('GET', `/api/price-lookup?startLocationId=${start}&endLocationId=${end}`, dispatcher)
  expect(await noClass.json()).toMatchObject({ reason: 'no_class' })

  const rows = await auditRows(created.tenantId)
  const text = JSON.stringify(rows)
  expect(text).not.toContain('Estate')
  expect(text).not.toContain('Airport')
  expect(text).not.toContain('40.00')
  expect(text).not.toContain('15.00')
  expect(rows.filter(entry => entry.action === 'vehicle_class.archived')).toHaveLength(1)
  // Two adds and two moves. Each move writes a remove and an add.
  expect(rows.filter(entry => entry.action === 'price_zone.location_removed')).toHaveLength(2)
  expect(rows.filter(entry => entry.action === 'price_zone.location_added')).toHaveLength(4)
})

it('another Tenant cannot read or change this price list', async () => {
  const firmA = await tenant('plt-iso-a', 'Ana Admin')
  const firmB = await tenant('plt-iso-b', 'Boris Admin')
  const adminA = await signIn('plt-iso-a-admin@example.test')
  const adminB = await signIn('plt-iso-b-admin@example.test')
  const added = await call('POST', '/api/vehicle-classes', adminA, { name: 'Estate' })
  expect(added.status).toBe(200)
  const row = await added.json() as { id: string }
  const zone = await call('POST', '/api/price-zones', adminA, { name: 'Airport' })
  const zoneRow = await zone.json() as { id: string }
  const locationB = await insertLocation(firmB.tenantId, 'Hotel B')

  expect((await call('GET', '/api/vehicle-classes', adminB)).status).toBe(200)
  expect(await (await call('GET', '/api/vehicle-classes', adminB)).json()).toEqual({ vehicleClasses: [] })
  expect((await call('PATCH', `/api/vehicle-classes/${row.id}`, adminB, { name: 'Stolen' })).status).toBe(404)
  expect((await call('POST', `/api/price-zones/${zoneRow.id}/locations`, adminB, { locationId: locationB })).status).toBe(404)
  expect((await call('POST', `/api/price-zones/${zoneRow.id}/locations`, adminA, { locationId: locationB })).status).toBe(404)
  expect(await (await call('GET', '/api/vehicle-classes', adminA)).json()).toEqual({
    vehicleClasses: [expect.objectContaining({ id: row.id, name: 'Estate' })],
  })
  expect(firmA.tenantId).not.toBe(firmB.tenantId)
})
