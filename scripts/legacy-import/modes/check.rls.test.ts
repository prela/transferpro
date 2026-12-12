import type { TenantRole } from '../../../shared'
import type { HttpExchange } from '../http-transport'
import { loadEnvFile } from 'node:process'
import { hashPassword } from 'better-auth/crypto'
import { createApp, createError, toWebHandler } from 'h3'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import authRoute from '../../../server/api/auth/[...all]'
import clientsRoute from '../../../server/api/clients.get'
import locationsRoute from '../../../server/api/locations.get'
import partnersRoute from '../../../server/api/partners.get'
import sessionRoute from '../../../server/api/session.get'
import { closeTenantRuntime, createTenant, DEMO_TENANT_ID } from '../../../server/modules/tenancy'
import { fakePorts } from '../fakes'
import { createHttpTransport } from '../http-transport'
import { runLegacyImport } from '../run'
import { createTerminal } from '../terminal'

/**
 * Check mode against the real sign-in and session handlers. The transport
 * is the real one. The exchange calls the handlers in process so Origin
 * can be the auth base URL: a random port would not be a trusted origin,
 * and fetch cannot set Origin.
 * Rows below are invented. Nothing from the legacy export is here.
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
const server = required('BETTER_AUTH_URL')
const password = 'lic617-check-password'
const authPool = new pg.Pool({ connectionString: authDatabaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateDatabaseUrl })

const app = createApp()
app.use((event) => {
  const path = event.path.split('?')[0] ?? ''
  if (path === '/api/session')
    return sessionRoute(event)
  if (path === '/api/locations')
    return locationsRoute(event)
  if (path === '/api/partners')
    return partnersRoute(event)
  if (path === '/api/clients')
    return clientsRoute(event)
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
  await clean()
  await closeTenantRuntime()
  await authPool.end()
  await ownerPool.end()
})

async function clean(): Promise<void> {
  const auth = await authPool.connect()
  const owner = await ownerPool.connect()
  try {
    await auth.query('begin')
    await auth.query(`delete from auth.session where user_id in (select id from auth."user" where email like 'lic617-%@example.test')`)
    await auth.query(`delete from auth.account where user_id in (select id from auth."user" where email like 'lic617-%@example.test')`)
    await auth.query(`delete from auth.member where user_id in (select id from auth."user" where email like 'lic617-%@example.test')`)
    await auth.query(`delete from auth.member where organization_id in (select id from auth.organization where slug like 'lic617-%')`)
    await auth.query(`delete from auth."user" where email like 'lic617-%@example.test'`)
    await auth.query('commit')
    await owner.query('begin')
    await owner.query(`delete from app.tenant_settings where tenant_id::text in (
      select id from auth.organization where slug like 'lic617-%'
    )`)
    await owner.query('commit')
    await auth.query(`delete from auth.organization where slug like 'lic617-%'`)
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

async function catalogue(tenantId: string) {
  const result = await ownerPool.query<{ locations: number, clients: number, partners: number }>(
    `select
       (select count(*)::int from app.locations where tenant_id = $1) as locations,
       (select count(*)::int from app.clients where tenant_id = $1) as clients,
       (select count(*)::int from app.partners where tenant_id = $1) as partners`,
    [tenantId],
  )
  return result.rows[0]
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

async function checkRun(input: { readonly email: string, readonly tenantId: string, readonly confirm: string }) {
  const screen: string[] = []
  const paths: string[] = []
  const transport = createHttpTransport({
    server,
    tenantId: input.tenantId,
    exchange: async (request) => {
      paths.push(`${request.method} ${request.path}`)
      return exchange(request)
    },
    sleep: async () => {},
  })
  const terminal = createTerminal({
    async readLine(prompt) {
      screen.push(prompt)
      if (prompt.startsWith('Email'))
        return input.email
      return input.confirm
    },
    async readSecret() {
      return password
    },
    write(text) {
      screen.push(text)
    },
  })
  const before = await catalogue(input.tenantId)
  const result = await runLegacyImport(
    ['check', '--tenant', input.tenantId, '--server', server],
    fakePorts({ transport, terminal }),
  )
  const after = await catalogue(input.tenantId)
  return { result, paths, screen, before, after }
}

it('a Dispatcher stops when the airport code is missing, and nothing is written', async () => {
  const created = await createTenant({
    name: 'Check Office',
    slug: 'lic617-dispatcher',
    adminEmail: 'lic617-dispatcher-admin@example.test',
    adminName: 'Ada Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  await addMember(created.tenantId, 'lic617-dispatcher@example.test', 'Ada Dispatcher', 'dispatcher')

  const ran = await checkRun({
    email: 'lic617-dispatcher@example.test',
    tenantId: created.tenantId,
    confirm: 'yes',
  })

  expect(ran.result).toMatchObject({
    exitCode: 1,
    report: [{ class: 'stop', reason: 'airport-not-found', record: 'location' }],
  })
  expect(ran.screen.join('\n')).toContain('The airport is not in the Tenant.')
  expect(ran.screen.join('\n')).toContain('Tenant: Check Office')
  expect(ran.screen.join('\n')).toContain('Role: dispatcher')
  expect(ran.paths).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'GET /api/locations?includeArchived=true',
    'GET /api/partners?includeArchived=true',
    'GET /api/clients',
    'POST /api/auth/sign-out',
  ])
  expect(ran.paths.filter(path => path.startsWith('POST') && !path.includes('/api/auth/'))).toEqual([])
  expect(ran.before).toEqual(ran.after)
  expect(ran.screen.join('\n')).not.toContain(password)
})

it('a Driver is refused and nothing is written', async () => {
  const created = await createTenant({
    name: 'Check Garage',
    slug: 'lic617-driver',
    adminEmail: 'lic617-driver-admin@example.test',
    adminName: 'Boris Admin',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  await addMember(created.tenantId, 'lic617-driver@example.test', 'Boris Driver', 'driver')

  const ran = await checkRun({
    email: 'lic617-driver@example.test',
    tenantId: created.tenantId,
    confirm: 'yes',
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report[0]).toMatchObject({ class: 'stop', reason: 'role-refused', record: 'session' })
  expect(ran.screen.join('\n')).toContain('The role is not Admin or Dispatcher.')
  expect(ran.screen.join('\n')).not.toContain('Type yes to continue')
  expect(ran.paths).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'POST /api/auth/sign-out',
  ])
  expect(ran.before).toEqual(ran.after)
})

it('an account with two memberships stops and nothing is written', async () => {
  const alpha = await createTenant({
    name: 'Check Alpha',
    slug: 'lic617-alpha',
    adminEmail: 'lic617-alpha-admin@example.test',
    adminName: 'Cara Alpha',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  const beta = await createTenant({
    name: 'Check Beta',
    slug: 'lic617-beta',
    adminEmail: 'lic617-beta-admin@example.test',
    adminName: 'Dora Beta',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl,
  })
  const userId = crypto.randomUUID()
  await authPool.query(
    `insert into auth."user" (id, name, email, email_verified, created_at, updated_at)
     values ($1, 'Both Memberships', 'lic617-both@example.test', true, now(), now())`,
    [userId],
  )
  await authPool.query(
    `insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at)
     values ($1, $2, 'credential', $2, $3, now(), now())`,
    [crypto.randomUUID(), userId, await hashPassword(password)],
  )
  await authPool.query(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     values ($1, $2, $3, 'dispatcher', now())`,
    [crypto.randomUUID(), alpha.tenantId, userId],
  )
  await authPool.query(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     values ($1, $2, $3, 'driver', now())`,
    [crypto.randomUUID(), beta.tenantId, userId],
  )

  const ran = await checkRun({
    email: 'lic617-both@example.test',
    tenantId: alpha.tenantId,
    confirm: 'yes',
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report[0]).toMatchObject({
    class: 'stop',
    reason: 'no-active-tenant',
    record: 'session',
    status: 409,
  })
  expect(ran.screen.join('\n')).toContain('The operator\'s account must be a Member of the target Tenant only.')
  expect(ran.screen.join('\n')).not.toContain('Type yes to continue')
  expect(ran.paths).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'POST /api/auth/sign-out',
  ])
  expect(ran.before).toEqual(ran.after)
  const betaAfter = await catalogue(beta.tenantId)
  expect(betaAfter).toEqual({ locations: 0, clients: 0, partners: 0 })
})

it('the demo Tenant is refused and nothing is written', async () => {
  const existing = await authPool.query('select slug from auth.organization where id = $1', [DEMO_TENANT_ID])
  let createdDemo = false
  if ((existing.rowCount ?? 0) === 0) {
    createdDemo = true
    await authPool.query(
      `insert into auth.organization (id, name, slug, created_at)
       values ($1, 'Check Demo', 'lic617-demo', now())`,
      [DEMO_TENANT_ID],
    )
    await ownerPool.query(
      `insert into app.tenant_settings (
         tenant_id, default_locale, time_zone, airport_wait_minutes, elsewhere_wait_minutes,
         operational_day_start_hour, transfer_duration_minutes, relocation_gap_minutes
       )
       values ($1, 'hr', 'Europe/Zagreb', 90, 25, 5, 60, 15)`,
      [DEMO_TENANT_ID],
    )
  }
  await addMember(DEMO_TENANT_ID, 'lic617-demo-dispatcher@example.test', 'Eva Demo', 'dispatcher')

  try {
    const ran = await checkRun({
      email: 'lic617-demo-dispatcher@example.test',
      tenantId: DEMO_TENANT_ID,
      confirm: 'yes',
    })
    expect(ran.result.exitCode).toBe(1)
    expect(ran.result.report[0]).toMatchObject({ class: 'stop', reason: 'demo-tenant', record: 'tenant' })
    expect(ran.screen.join('\n')).toContain('The target is the demo Tenant.')
    expect(ran.screen.join('\n')).not.toContain('Type yes to continue')
    expect(ran.paths).toEqual([
      'POST /api/auth/sign-in/email',
      'GET /api/session',
      'POST /api/auth/sign-out',
    ])
    expect(ran.before).toEqual(ran.after)
  }
  finally {
    if (createdDemo) {
      await ownerPool.query('delete from app.tenant_settings where tenant_id = $1', [DEMO_TENANT_ID])
      await authPool.query('delete from auth.organization where id = $1 and slug = $2', [DEMO_TENANT_ID, 'lic617-demo'])
    }
  }
})
