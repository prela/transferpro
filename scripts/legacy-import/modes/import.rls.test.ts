import type { TenantRole } from '../../../shared'
import type { HttpExchange, HttpExchangeRequest } from '../http-transport'
import type { Part2 } from '../ports'
import { loadEnvFile } from 'node:process'
import { hashPassword } from 'better-auth/crypto'
import { createApp, createError, toWebHandler } from 'h3'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import authRoute from '../../../server/api/auth/[...all]'
import clientsGet from '../../../server/api/clients.get'
import clientsPost from '../../../server/api/clients.post'
import billingGet from '../../../server/api/clients/[id]/billing-details.get'
import billingPut from '../../../server/api/clients/[id]/billing-details.put'
import noteGet from '../../../server/api/clients/[id]/note.get'
import notePut from '../../../server/api/clients/[id]/note.put'
import locationsGet from '../../../server/api/locations.get'
import locationsPost from '../../../server/api/locations.post'
import partnersGet from '../../../server/api/partners.get'
import partnersPost from '../../../server/api/partners.post'
import sessionRoute from '../../../server/api/session.get'
import { lastTestMapsQuery, lastTestPlaceReference } from '../../../server/modules/locations/infrastructure/maps'
import { closeTenantRuntime, createTenant } from '../../../server/modules/tenancy'
import { emptyPart2, fakePorts, fakeStagingStore } from '../fakes'
import { createHttpTransport } from '../http-transport'
import { runLegacyImport } from '../run'
import { createTerminal } from '../terminal'

/**
 * Import mode against the real sign-in, session, Location, Client, and Partner routes.
 * Rows below are invented. Nothing from the legacy export is here.
 * The transport is the real one. The exchange calls the handlers in
 * process so Origin can be the auth base URL.
 */
loadEnvFile('.env')
loadEnvFile('.env.migrate')
// Maps stay off for this file. The test runtime still answers Embed from
// the fake adapter; the import must not ask it to suggest or check a place,
// and the stored place reference stays empty.
const previousMaps = process.env.MAPS
process.env.MAPS = 'none'

function required(name: string): string {
  const value = process.env[name]
  if (!value)
    throw new Error(`${name} is required`)
  return value
}

const authDatabaseUrl = required('AUTH_DATABASE_URL')
const migrateDatabaseUrl = required('DATABASE_MIGRATE_URL')
const server = required('BETTER_AUTH_URL')
const password = 'lic620-import-password'
const authPool = new pg.Pool({ connectionString: authDatabaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateDatabaseUrl })

const app = createApp()
app.use((event) => {
  const path = event.path.split('?')[0] ?? ''
  if (path === '/api/session')
    return sessionRoute(event)
  if (path === '/api/locations' && event.method === 'POST')
    return locationsPost(event)
  if (path === '/api/locations')
    return locationsGet(event)
  if (path === '/api/partners' && event.method === 'POST')
    return partnersPost(event)
  if (path === '/api/partners')
    return partnersGet(event)
  if (path === '/api/clients' && event.method === 'POST')
    return clientsPost(event)
  if (path === '/api/clients')
    return clientsGet(event)
  const clientCard = /^\/api\/clients\/([^/]+)\/(billing-details|note)$/.exec(path)
  const clientId = clientCard?.[1]
  const clientAction = clientCard?.[2]
  if (clientId !== undefined && clientAction !== undefined) {
    event.context.params = { id: clientId }
    if (clientAction === 'billing-details')
      return event.method === 'PUT' ? billingPut(event) : billingGet(event)
    return event.method === 'PUT' ? notePut(event) : noteGet(event)
  }
  if (path.startsWith('/api/auth'))
    return authRoute(event)
  throw createError({ statusCode: 404 })
})
const call = toWebHandler(app)

const exchange: HttpExchange = async (request) => {
  const headers = new Headers()
  for (const [key, value] of Object.entries(request.headers))
    headers.set(key, value)
  const response = await call(new Request(new URL(request.path, server), {
    method: request.method,
    headers,
    ...(request.body === undefined ? {} : { body: request.body }),
  }))
  const text = await response.text()
  let body: unknown = null
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as unknown
    }
    catch {
      body = null
    }
  }
  const headerRecord: Record<string, string> = {}
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() !== 'set-cookie')
      headerRecord[key] = value
  })
  return {
    status: response.status,
    headers: headerRecord,
    setCookie: response.headers.getSetCookie(),
    body,
  }
}

beforeAll(clean)
afterAll(async () => {
  if (previousMaps === undefined)
    delete process.env.MAPS
  else
    process.env.MAPS = previousMaps
  await clean()
  await closeTenantRuntime()
  await authPool.end()
  await ownerPool.end()
})

async function clean(): Promise<void> {
  const auth = await authPool.connect()
  const owner = await ownerPool.connect()
  try {
    await owner.query('begin')
    await owner.query(`delete from app.mail_outbox where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query(`delete from app.rides where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query(`delete from app.client_notes where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query(`delete from app.client_billing_details where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query(`delete from app.client_contact_persons where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query(`delete from app.clients where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query(`delete from app.unavailability_windows where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query(`delete from app.partners where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query(`delete from app.locations where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query(`delete from app.tenant_settings where tenant_id::text in (
      select id from auth.organization where slug like 'lic620-%'
    )`)
    await owner.query('commit')
    await auth.query('begin')
    await auth.query(`delete from auth.session where user_id in (select id from auth."user" where email like 'lic620-%@example.test')`)
    await auth.query(`delete from auth.account where user_id in (select id from auth."user" where email like 'lic620-%@example.test')`)
    await auth.query(`delete from auth.member where user_id in (select id from auth."user" where email like 'lic620-%@example.test')`)
    await auth.query(`delete from auth.member where organization_id in (select id from auth.organization where slug like 'lic620-%')`)
    await auth.query(`delete from auth."user" where email like 'lic620-%@example.test'`)
    await auth.query(`delete from auth.organization where slug like 'lic620-%'`)
    await auth.query('commit')
  }
  catch (error) {
    await auth.query('rollback')
    await owner.query('rollback')
    throw error
  }
  finally {
    auth.release()
    owner.release()
  }
}

async function addMember(tenantId: string, email: string, name: string, role: TenantRole): Promise<void> {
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
}

async function insertAirport(tenantId: string): Promise<void> {
  await ownerPool.query(
    `insert into app.locations (tenant_id, name, kind, iata)
     values ($1, 'North Field', 'airport', 'NTH')`,
    [tenantId],
  )
}

function plan(): Part2 {
  return {
    ...emptyPart2(),
    locationPlan: {
      airportIata: 'NTH',
      locations: [
        { name: 'Cedar Annex', kind: 'hotel', address: '2 Mill Road', priceZone: 'zone-cedar' },
        { name: 'Birch Shed', kind: 'address', address: '9 Hill', priceZone: 'zone-birch' },
      ],
    },
  }
}

async function importRun(input: {
  readonly email: string
  readonly tenantId: string
  readonly claimTenantId?: string
  readonly part2: Part2
  readonly failSecondCreate?: boolean
  readonly failBilling?: boolean
}) {
  const paths: string[] = []
  let creates = 0
  let billingPuts = 0
  const staged = fakeStagingStore({ part2: input.part2 })
  const transport = createHttpTransport({
    server,
    tenantId: input.claimTenantId ?? input.tenantId,
    exchange: async (request: HttpExchangeRequest) => {
      paths.push(`${request.method} ${request.path}`)
      if (request.method === 'POST' && request.path === '/api/locations') {
        creates += 1
        if (input.failSecondCreate === true && creates === 2) {
          return { status: 500, headers: { 'x-request-id': 'req-stop' }, body: null }
        }
      }
      if (request.method === 'PUT' && request.path.endsWith('/billing-details')) {
        billingPuts += 1
        if (input.failBilling === true && billingPuts === 1) {
          return { status: 500, headers: { 'x-request-id': 'req-billing-stop' }, body: null }
        }
      }
      return exchange(request)
    },
    sleep: async () => {},
  })
  const screen: string[] = []
  const terminal = createTerminal({
    async readLine(prompt) {
      screen.push(prompt)
      if (prompt.startsWith('Email'))
        return input.email
      return 'yes'
    },
    async readSecret() {
      return password
    },
    write(text) {
      screen.push(text)
    },
  })
  const lookups = lastTestMapsQuery()
  const placeChecks = lastTestPlaceReference()
  const result = await runLegacyImport(
    ['import', '--tenant', input.tenantId, '--server', server],
    fakePorts({ transport, terminal, staging: staged.store }),
  )
  return { result, paths, screen, staged, lookups, placeChecks }
}

it('writes only in the importing Tenant, resumes without a double, and leaves maps, rides, and mail alone', async () => {
  const yard = await createTenant({
    name: 'Import Yard',
    slug: 'lic620-yard',
    adminEmail: 'lic620-yard-admin@example.test',
    adminName: 'Ada Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  const other = await createTenant({
    name: 'Import Other',
    slug: 'lic620-other',
    adminEmail: 'lic620-other-admin@example.test',
    adminName: 'Bea Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  await addMember(yard.tenantId, 'lic620-yard@example.test', 'Ada Dispatcher', 'dispatcher')
  await addMember(other.tenantId, 'lic620-other@example.test', 'Bea Dispatcher', 'dispatcher')
  await insertAirport(yard.tenantId)

  const stopped = await importRun({
    email: 'lic620-yard@example.test',
    tenantId: yard.tenantId,
    part2: plan(),
    failSecondCreate: true,
  })
  expect(stopped.result.exitCode).toBe(1)
  expect(stopped.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'location',
    status: 500,
    requestId: 'req-stop',
  }])
  expect(stopped.paths.filter(path => path.startsWith('POST /api/locations'))).toHaveLength(2)
  expect(stopped.paths.at(-1)).toBe('POST /api/auth/sign-out')
  expect(stopped.staged.snapshot().part2.map).toHaveLength(1)
  const createdId = stopped.staged.snapshot().part2.map[0]?.transferproId
  expect(createdId).toEqual(expect.any(String))

  const resumed = await importRun({
    email: 'lic620-yard@example.test',
    tenantId: yard.tenantId,
    part2: stopped.staged.snapshot().part2,
  })
  expect(resumed.result.exitCode).toBe(0)
  expect(resumed.paths.filter(path => path.startsWith('POST /api/locations'))).toHaveLength(1)
  expect(resumed.staged.snapshot().part2.map).toHaveLength(2)
  expect(resumed.staged.snapshot().part2.map[0]?.transferproId).toBe(createdId)

  const rows = await ownerPool.query<{ name: string, place_ref: string | null, place_ref_checked_at: Date | null }>(
    `select name, place_ref, place_ref_checked_at
     from app.locations
     where tenant_id = $1 and kind <> 'airport'
     order by name`,
    [yard.tenantId],
  )
  expect(rows.rows.map(row => row.name)).toEqual(['Birch Shed', 'Cedar Annex'])
  expect(rows.rows.every(row => row.place_ref === null && row.place_ref_checked_at === null)).toBe(true)
  expect((await ownerPool.query('select count(*)::int as n from app.locations where tenant_id = $1', [other.tenantId])).rows[0]?.n).toBe(0)

  const reader = createHttpTransport({
    server,
    tenantId: other.tenantId,
    exchange,
    sleep: async () => {},
  })
  const signed = await reader.send({
    method: 'POST',
    path: '/api/auth/sign-in/email',
    body: { email: 'lic620-other@example.test', password },
  })
  expect(signed.status).toBe(200)
  const listed = await reader.send({ method: 'GET', path: '/api/locations?includeArchived=true' })
  expect(listed.status).toBe(200)
  expect(JSON.stringify(listed.body)).not.toContain('Cedar Annex')
  expect(JSON.stringify(listed.body)).not.toContain('Birch Shed')
  expect(JSON.stringify(listed.body)).not.toContain(createdId ?? '')
  await reader.send({ method: 'POST', path: '/api/auth/sign-out', body: {} })

  const actor = await authPool.query<{ id: string }>(
    'select id from auth."user" where email = $1',
    ['lic620-yard@example.test'],
  )
  const audit = await ownerPool.query<{ action: string, actor_user_id: string, data: unknown }>(
    `select action::text as action, actor_user_id, data
     from app.audit_entry
     where tenant_id = $1 and action::text = 'location.created'
     order by occurred_at, id`,
    [yard.tenantId],
  )
  expect(audit.rows).toHaveLength(2)
  expect(audit.rows.every(row => row.action === 'location.created' && row.actor_user_id === actor.rows[0]?.id)).toBe(true)
  const auditText = JSON.stringify(audit.rows)
  expect(auditText).not.toContain('Cedar Annex')
  expect(auditText).not.toContain('2 Mill Road')
  expect(auditText).not.toContain('Birch Shed')
  expect(auditText).not.toContain('9 Hill')
  expect(auditText).not.toContain('lic620-yard@example.test')

  expect((await ownerPool.query('select count(*)::int as n from app.rides where tenant_id = $1', [yard.tenantId])).rows[0]?.n).toBe(0)
  expect((await ownerPool.query('select count(*)::int as n from app.mail_outbox where tenant_id = $1', [yard.tenantId])).rows[0]?.n).toBe(0)
  expect(lastTestMapsQuery()).toBe(stopped.lookups)
  expect(lastTestPlaceReference()).toBe(stopped.placeChecks)
  expect(stopped.screen.join('\n')).not.toContain(password)
  expect(resumed.screen.join('\n')).not.toContain('Cedar Annex')
  expect(JSON.stringify(resumed.result.report)).not.toContain('Cedar Annex')
  expect(JSON.stringify(stopped.result.report)).not.toContain('Cedar Annex')
})

it('refuses a claim for another Tenant and writes nothing', async () => {
  const home = await createTenant({
    name: 'Import Home',
    slug: 'lic620-home',
    adminEmail: 'lic620-home-admin@example.test',
    adminName: 'Cara Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  const away = await createTenant({
    name: 'Import Away',
    slug: 'lic620-away',
    adminEmail: 'lic620-away-admin@example.test',
    adminName: 'Dora Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  await addMember(home.tenantId, 'lic620-home@example.test', 'Cara Dispatcher', 'dispatcher')
  await insertAirport(home.tenantId)

  const ran = await importRun({
    email: 'lic620-home@example.test',
    tenantId: home.tenantId,
    claimTenantId: away.tenantId,
    part2: plan(),
  })
  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report[0]).toMatchObject({
    class: 'stop',
    reason: 'request-failed',
    record: 'location',
    status: 409,
  })
  expect(ran.paths.filter(path => path.startsWith('POST /api/locations'))).toHaveLength(1)
  expect(ran.paths.at(-1)).toBe('POST /api/auth/sign-out')
  const homeRows = await ownerPool.query(
    `select count(*)::int as n from app.locations where tenant_id = $1 and kind <> 'airport'`,
    [home.tenantId],
  )
  const awayRows = await ownerPool.query(
    'select count(*)::int as n from app.locations where tenant_id = $1',
    [away.tenantId],
  )
  expect(homeRows.rows[0]?.n).toBe(0)
  expect(awayRows.rows[0]?.n).toBe(0)
  expect(JSON.stringify(ran.result.report)).not.toContain('Cedar Annex')
  expect(ran.screen.join('\n')).not.toContain(password)
})

it('adopts a hand-typed Location of the same normalised place and does not create another', async () => {
  const yard = await createTenant({
    name: 'Import Adopt',
    slug: 'lic620-adopt',
    adminEmail: 'lic620-adopt-admin@example.test',
    adminName: 'Eva Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  await addMember(yard.tenantId, 'lic620-adopt@example.test', 'Eva Dispatcher', 'dispatcher')
  await insertAirport(yard.tenantId)
  const handTypedId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  await ownerPool.query(
    `insert into app.locations (id, tenant_id, name, kind, address)
     values ($1, $2, 'CEDAR ANNEX', 'hotel', '2  mill road')`,
    [handTypedId, yard.tenantId],
  )
  const lookups = lastTestMapsQuery()
  const placeChecks = lastTestPlaceReference()

  const ran = await importRun({
    email: 'lic620-adopt@example.test',
    tenantId: yard.tenantId,
    part2: {
      ...emptyPart2(),
      locationPlan: {
        airportIata: 'NTH',
        locations: [
          { name: 'Cedar Annex', kind: 'hotel', address: '2 Mill Road', priceZone: 'zone-cedar' },
        ],
      },
    },
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([{
    class: 'report',
    reason: 'record-adopted',
    record: 'location',
    transferproId: handTypedId,
  }])
  expect(ran.paths.filter(path => path.startsWith('POST /api/locations'))).toEqual([])
  expect(ran.paths.at(-1)).toBe('POST /api/auth/sign-out')
  expect(ran.staged.snapshot().part2.map).toEqual([
    { record: 'location', transferproId: handTypedId, sourceKey: 'cedar annex\n2 mill road' },
  ])
  const rows = await ownerPool.query<{ name: string, place_ref: string | null }>(
    `select name, place_ref from app.locations
     where tenant_id = $1 and kind <> 'airport'`,
    [yard.tenantId],
  )
  expect(rows.rows).toEqual([{ name: 'CEDAR ANNEX', place_ref: null }])
  const created = await ownerPool.query(
    `select count(*)::int as n from app.audit_entry
     where tenant_id = $1 and action::text = 'location.created'`,
    [yard.tenantId],
  )
  expect(created.rows[0]?.n).toBe(0)
  expect(lastTestMapsQuery()).toBe(lookups)
  expect(lastTestPlaceReference()).toBe(placeChecks)
  expect(process.env.MAPS).toBe('none')
  expect(JSON.stringify(ran.result.report)).not.toContain('CEDAR ANNEX')
  expect(JSON.stringify(ran.result.report)).not.toContain('Mill')
  expect(ran.screen.join('\n')).not.toContain(password)
})

const deskName = 'Cedar Desk'
const agencyName = 'Cedar Agency'
const deskPhone = '+385 21 555'
const deskEmail = 'ops@cedar.test'
const agencyOib = '12345678903'
const agencyNote = 'Rok plaćanja: 14'

function partyPlan(): Part2 {
  return {
    ...emptyPart2(),
    locationPlan: { airportIata: 'NTH', locations: [] },
    clientPartnerPlan: {
      partners: [{ rowId: 1, name: deskName, phone: deskPhone, email: deskEmail, note: agencyNote }],
      clients: [{
        rowId: 2,
        name: agencyName,
        kind: 'agency',
        billing: {
          legalName: agencyName,
          country: 'HR',
          oib: agencyOib,
          vatId: null,
          address: '1 Lane, 10000, South Town',
          guestNameOnInvoice: false,
        },
        note: `${agencyNote}\nE-mail za račune: bills@cedar.test\nTelefon: ${deskPhone}`,
      }],
    },
  }
}

it('imports a Partner and a Client only in that Tenant', async () => {
  const yard = await createTenant({
    name: 'Import Party',
    slug: 'lic620-party',
    adminEmail: 'lic620-party-admin@example.test',
    adminName: 'Fay Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  const other = await createTenant({
    name: 'Import Party Other',
    slug: 'lic620-party-other',
    adminEmail: 'lic620-party-other-admin@example.test',
    adminName: 'Gus Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  await addMember(yard.tenantId, 'lic620-party@example.test', 'Fay Dispatcher', 'dispatcher')
  await addMember(other.tenantId, 'lic620-party-other@example.test', 'Gus Dispatcher', 'dispatcher')
  await insertAirport(yard.tenantId)

  const ran = await importRun({
    email: 'lic620-party@example.test',
    tenantId: yard.tenantId,
    part2: partyPlan(),
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.paths.filter(path => path.startsWith('POST /api/partners'))).toHaveLength(1)
  expect(ran.paths.filter(path => path.startsWith('POST /api/clients'))).toHaveLength(1)
  expect(ran.paths.some(path => path.startsWith('PUT ') && path.includes('/billing-details'))).toBe(true)
  expect(ran.paths.some(path => path.startsWith('PUT ') && path.endsWith('/note'))).toBe(true)
  const partnerAt = ran.paths.findIndex(path => path.startsWith('POST /api/partners'))
  const clientAt = ran.paths.findIndex(path => path.startsWith('POST /api/clients'))
  expect(partnerAt).toBeGreaterThan(-1)
  expect(clientAt).toBeGreaterThan(partnerAt)

  const partners = await ownerPool.query<{ name: string }>(
    'select name from app.partners where tenant_id = $1',
    [yard.tenantId],
  )
  const clients = await ownerPool.query<{ name: string, kind: string }>(
    'select name, kind from app.clients where tenant_id = $1',
    [yard.tenantId],
  )
  expect(partners.rows).toEqual([{ name: deskName }])
  expect(clients.rows).toEqual([{ name: agencyName, kind: 'agency' }])
  expect((await ownerPool.query('select count(*)::int as n from app.client_billing_details where tenant_id = $1', [yard.tenantId])).rows[0]?.n).toBe(1)
  expect((await ownerPool.query('select count(*)::int as n from app.client_notes where tenant_id = $1', [yard.tenantId])).rows[0]?.n).toBe(1)
  expect((await ownerPool.query('select count(*)::int as n from app.partners where tenant_id = $1', [other.tenantId])).rows[0]?.n).toBe(0)
  expect((await ownerPool.query('select count(*)::int as n from app.clients where tenant_id = $1', [other.tenantId])).rows[0]?.n).toBe(0)

  const reader = createHttpTransport({
    server,
    tenantId: other.tenantId,
    exchange,
    sleep: async () => {},
  })
  expect((await reader.send({
    method: 'POST',
    path: '/api/auth/sign-in/email',
    body: { email: 'lic620-party-other@example.test', password },
  })).status).toBe(200)
  const listedClients = await reader.send({ method: 'GET', path: '/api/clients' })
  const listedPartners = await reader.send({ method: 'GET', path: '/api/partners?includeArchived=true' })
  expect(listedClients.status).toBe(200)
  expect(listedPartners.status).toBe(200)
  expect(JSON.stringify(listedClients.body)).not.toContain(agencyName)
  expect(JSON.stringify(listedPartners.body)).not.toContain(deskName)
  await reader.send({ method: 'POST', path: '/api/auth/sign-out', body: {} })

  const actor = await authPool.query<{ id: string }>(
    'select id from auth."user" where email = $1',
    ['lic620-party@example.test'],
  )
  const audit = await ownerPool.query<{ action: string, actor_user_id: string, data: unknown }>(
    `select action::text as action, actor_user_id, data
     from app.audit_entry
     where tenant_id = $1
       and action::text in ('partner.created', 'client.created', 'billing_details.saved', 'client_note.saved')
     order by occurred_at, id`,
    [yard.tenantId],
  )
  expect(audit.rows.map(row => row.action)).toEqual([
    'partner.created',
    'client.created',
    'billing_details.saved',
    'client_note.saved',
  ])
  expect(audit.rows.every(row => row.actor_user_id === actor.rows[0]?.id)).toBe(true)
  const auditText = JSON.stringify(audit.rows)
  expect(auditText).not.toContain(deskName)
  expect(auditText).not.toContain(agencyName)
  expect(auditText).not.toContain(deskPhone)
  expect(auditText).not.toContain(deskEmail)
  expect(auditText).not.toContain(agencyOib)
  expect(auditText).not.toContain(agencyNote)
  expect(JSON.stringify(ran.result.report)).not.toContain(deskName)
  expect(JSON.stringify(ran.result.report)).not.toContain(agencyOib)
  expect(ran.screen.join('\n')).not.toContain(password)
})

it('resumes a Client after a stop between its steps and does not create it twice', async () => {
  const yard = await createTenant({
    name: 'Import Resume',
    slug: 'lic620-resume',
    adminEmail: 'lic620-resume-admin@example.test',
    adminName: 'Hal Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  await addMember(yard.tenantId, 'lic620-resume@example.test', 'Hal Dispatcher', 'dispatcher')
  await insertAirport(yard.tenantId)
  const clientOnly: Part2 = {
    ...partyPlan(),
    clientPartnerPlan: { clients: partyPlan().clientPartnerPlan.clients, partners: [] },
  }

  const stopped = await importRun({
    email: 'lic620-resume@example.test',
    tenantId: yard.tenantId,
    part2: clientOnly,
    failBilling: true,
  })
  expect(stopped.result.exitCode).toBe(1)
  expect(stopped.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'client',
    status: 500,
    requestId: 'req-billing-stop',
  }])
  expect(stopped.paths.filter(path => path.startsWith('POST /api/clients'))).toHaveLength(1)
  expect(stopped.staged.snapshot().part2.map).toHaveLength(1)
  const createdId = stopped.staged.snapshot().part2.map[0]?.transferproId

  const resumed = await importRun({
    email: 'lic620-resume@example.test',
    tenantId: yard.tenantId,
    part2: stopped.staged.snapshot().part2,
  })
  expect(resumed.result.exitCode).toBe(0)
  expect(resumed.paths.filter(path => path.startsWith('POST /api/clients'))).toEqual([])
  expect(resumed.paths.some(path => path.startsWith('PUT ') && path.includes('/billing-details'))).toBe(true)
  expect(resumed.paths.some(path => path.startsWith('PUT ') && path.endsWith('/note'))).toBe(true)
  expect((await ownerPool.query('select count(*)::int as n from app.clients where tenant_id = $1', [yard.tenantId])).rows[0]?.n).toBe(1)
  expect((await ownerPool.query('select count(*)::int as n from app.client_billing_details where tenant_id = $1', [yard.tenantId])).rows[0]?.n).toBe(1)
  expect((await ownerPool.query('select count(*)::int as n from app.client_notes where tenant_id = $1', [yard.tenantId])).rows[0]?.n).toBe(1)
  expect(resumed.staged.snapshot().part2.map[0]?.transferproId).toBe(createdId)
  expect(JSON.stringify(resumed.result.report)).not.toContain(agencyName)
  expect(JSON.stringify(stopped.result.report)).not.toContain(agencyOib)
})

it('a Driver is refused and nothing is written', async () => {
  const yard = await createTenant({
    name: 'Import Garage',
    slug: 'lic620-garage',
    adminEmail: 'lic620-garage-admin@example.test',
    adminName: 'Ida Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  await addMember(yard.tenantId, 'lic620-garage@example.test', 'Ida Driver', 'driver')

  const ran = await importRun({
    email: 'lic620-garage@example.test',
    tenantId: yard.tenantId,
    part2: partyPlan(),
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report[0]).toMatchObject({ class: 'stop', reason: 'role-refused', record: 'session' })
  expect(ran.paths.filter(path => path.startsWith('POST /api/'))).toEqual([
    'POST /api/auth/sign-in/email',
    'POST /api/auth/sign-out',
  ])
  expect((await ownerPool.query('select count(*)::int as n from app.clients where tenant_id = $1', [yard.tenantId])).rows[0]?.n).toBe(0)
  expect((await ownerPool.query('select count(*)::int as n from app.partners where tenant_id = $1', [yard.tenantId])).rows[0]?.n).toBe(0)
  expect(ran.screen.join('\n')).not.toContain(password)
  expect(ran.screen.join('\n')).not.toContain(deskName)
})
