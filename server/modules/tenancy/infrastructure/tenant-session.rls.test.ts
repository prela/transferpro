import type { IncomingMessage, Server } from 'node:http'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { loadEnvFile } from 'node:process'
import { sql } from 'drizzle-orm'
import { createApp, toNodeListener, toWebHandler } from 'h3'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { z } from 'zod'
import { chooseActiveTenant, closeTenantRuntime, listMembers, listTenantChoices, platformActorFromSession, readAuditLog, readSessionShell, switchActiveTenant, TenantAccessError, withTenantFromSession } from '..'
import authRoute from '../../../api/auth/[...all]'
import sessionRoute from '../../../api/session.get'
import tenantSwitchRoute from '../../../api/tenant-switch.post'
import { handleLoggedError, parseAppEnv, runWithRequestId } from '../../../core/index'
import { captureLogs } from '../../../core/testing'
import { listUpcomingRides } from '../../transfers'
import { insertMembership } from '../testing'
import { createAuth } from './auth'
import { createTenant } from './create-tenant'
import { acceptInvitation, createInvitation } from './invitation'

/**
 * Session seam: the operator script, the Better Auth cookie, and
 * withTenantFromSession. Rows are the observation. Policy text is not.
 */
loadEnvFile('.env')
loadEnvFile('.env.migrate')

function required(value: string | undefined, name: string): string {
  if (!value)
    throw new Error(`${name} is required`)
  return value
}

const databaseUrl = process.env.DATABASE_URL
const authDatabaseUrl = process.env.AUTH_DATABASE_URL
const queueDatabaseUrl = process.env.QUEUE_DATABASE_URL
const platformDatabaseUrl = process.env.PLATFORM_DATABASE_URL
const ownerUrl = process.env.DATABASE_MIGRATE_URL
const baseUrl = required(process.env.BETTER_AUTH_URL, 'BETTER_AUTH_URL')
if (!databaseUrl)
  throw new Error('DATABASE_URL is required (the transferpro_app role)')
if (!authDatabaseUrl)
  throw new Error('AUTH_DATABASE_URL is required (the transferpro_auth role)')
if (!queueDatabaseUrl)
  throw new Error('QUEUE_DATABASE_URL is required (the transferpro_queue role)')
if (!platformDatabaseUrl)
  throw new Error('PLATFORM_DATABASE_URL is required (the transferpro_platform role)')
if (!ownerUrl)
  throw new Error('DATABASE_MIGRATE_URL is required (the transferpro_owner role)')

const env = parseAppEnv({
  DATABASE_URL: databaseUrl,
  AUTH_DATABASE_URL: authDatabaseUrl,
  QUEUE_DATABASE_URL: queueDatabaseUrl,
  PLATFORM_DATABASE_URL: platformDatabaseUrl,
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  BETTER_AUTH_URL: baseUrl,
  NODE_ENV: 'test',
})

const password = 'slice10-session-password'
const scriptEmail = 'slice10-admin@example.com'
const scriptSlug = 'slice10-pilot'

const authPool = new pg.Pool({ connectionString: authDatabaseUrl })
const ownerPool = new pg.Pool({ connectionString: ownerUrl })

const fixtures = [
  { slug: scriptSlug, email: scriptEmail },
  { slug: 'slice10-other', email: scriptEmail },
  { slug: 'slice10-tenant-a', email: 'slice10-a@example.com' },
  { slug: 'slice10-tenant-b', email: 'slice10-b@example.com' },
  { slug: 'slice10-nomember', email: 'slice10-nomember@example.com' },
  { slug: 'slice10-page-signout', email: 'slice10-page-signout@example.com' },
  { slug: 'slice10-removed', email: 'slice10-removed@example.com' },
  { slug: 'slice10-prod', email: 'slice10-prod@example.com' },
  { slug: 'slice10-no-create-org', email: 'slice10-no-create-org@example.com' },
  { slug: 'slice10-gate-a', email: 'slice10-gate@example.com' },
  { slug: 'slice10-gate-b', email: 'slice10-gate-b@example.com' },
  { slug: 'slice10-gate-off', email: 'slice10-gate-off@example.com' },
  { slug: 'slice10-gate-left', email: 'slice10-gate-left@example.com' },
  { slug: 'slice10-gate-gone', email: 'slice10-gate-gone@example.com' },
  { slug: 'slice10-gate-pw', email: 'slice10-gate-pw@example.com' },
  { slug: 'slice10-gate-pw-b', email: 'slice10-gate-pw-b@example.com' },
  { slug: 'slice10-invite-home', email: 'slice10-invite-home@example.com' },
  { slug: 'slice10-invite-new', email: 'slice10-invite-new@example.com' },
  { slug: 'slice10-switch-a', email: 'slice10-switch@example.com' },
  { slug: 'slice10-switch-b', email: 'slice10-switch-b@example.com' },
]

// Owner reads are not tenant-scoped. A previous run's organization is
// already gone, so a slug delete cannot see these rows, and each rerun
// would count one more of the same name.
const gateSecretClient = 'GateSecretClient'
const switchAlphaSecret = 'Switch Alpha Secret'
const switchStolen = 'Switch Stolen'
const switchBetaOwn = 'Switch Beta Own'
const fixtureClientNames = [
  gateSecretClient,
  switchAlphaSecret,
  switchStolen,
  switchBetaOwn,
]

const settingsRows = z.object({
  rows: z.array(z.object({
    default_locale: z.string(),
    time_zone: z.string(),
  })),
  rowCount: z.number().nullable(),
})

let auth: ReturnType<typeof createAuth> | undefined
let authServer: Server | undefined
let authOrigin = ''

function currentAuth(): ReturnType<typeof createAuth> {
  if (!auth)
    throw new Error('auth is not open')
  return auth
}

/**
 * Nitro's node preset wraps the h3 app with `toNodeListener`. A web
 * Request through `toWebHandler` skips the IncomingMessage body stream
 * that used to make a body-less POST 415 before Better Auth 1.7.27.
 */
const authApp = createApp()
authApp.use(authRoute)

beforeAll(async () => {
  auth = createAuth(env)
  for (const fixture of fixtures)
    await removeFixture(fixture.slug, fixture.email)
  authOrigin = await new Promise((resolve, reject) => {
    const server = createServer(toNodeListener(authApp))
    authServer = server
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('auth test server did not bind a port'))
        return
      }
      resolve(`http://127.0.0.1:${address.port}`)
    })
  })
})

afterAll(async () => {
  for (const fixture of fixtures)
    await removeFixture(fixture.slug, fixture.email)
  await auth?.close()
  await closeTenantRuntime()
  await authPool.end()
  await ownerPool.end()
  await new Promise<void>((resolve, reject) => {
    if (!authServer) {
      resolve()
      return
    }
    authServer.close(error => error ? reject(error) : resolve())
  })
})

it('refuses the app role for provisioning', async () => {
  await expect(createTenant({
    name: 'Pilot',
    slug: 'slice10-app-role',
    adminEmail: 'slice10-app-role@example.com',
    adminName: 'Ada',
    password,
    authDatabaseUrl: databaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })).rejects.toThrow(/It must be transferpro_auth/)

  await expect(createTenant({
    name: 'Pilot',
    slug: 'slice10-owner-as-auth',
    adminEmail: 'slice10-owner-as-auth@example.com',
    adminName: 'Ada',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: authDatabaseUrl,
  })).rejects.toThrow(/It must be transferpro_owner/)
})

it('the sign-up endpoint is disabled', async () => {
  const response = await currentAuth().auth.handler(new Request(`${baseUrl}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'origin': baseUrl,
    },
    body: JSON.stringify({
      name: 'Ada',
      email: 'slice10-signup@example.com',
      password,
    }),
  }))
  expect(response.status).toBe(400)
  expect(await response.text()).toContain('EMAIL_PASSWORD_SIGN_UP_DISABLED')
})

it('a signed-in admin cannot create an organization', async () => {
  await createTenant({
    name: 'Cannot Create Org',
    slug: 'slice10-no-create-org',
    adminEmail: 'slice10-no-create-org@example.com',
    adminName: 'Ada',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  const signedIn = await signIn('slice10-no-create-org@example.com')

  // Positive control: the session is valid and authenticated
  const sessionCheck = await currentAuth().auth.handler(new Request(`${baseUrl}/api/auth/get-session`, {
    headers: {
      origin: baseUrl,
      cookie: signedIn.token,
    },
  }))
  expect(sessionCheck.status).toBe(200)

  // Try to create an organization through the Better Auth endpoint
  const response = await currentAuth().auth.handler(new Request(`${baseUrl}/api/auth/organization/create`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'origin': baseUrl,
      'cookie': signedIn.token,
    },
    body: JSON.stringify({
      name: 'Unauthorized Tenant',
      slug: 'slice10-unauthorized',
    }),
  }))

  // Better Auth returns 403 with a specific error when allowUserToCreateOrganization: false
  expect(response.status).toBe(403)
  const body = await response.text()
  expect(body).toContain('You are not allowed to create a new organization')

  // Verify the slug was not created
  const check = await authPool.query('select 1 from auth.organization where slug = $1', ['slice10-unauthorized'])
  expect(check.rowCount).toBe(0)
})

it('the provisioning script creates a tenant and an admin who can sign in and sign out', async () => {
  const created = runScript([
    '--name',
    'Pilot',
    '--slug',
    scriptSlug,
    '--admin-email',
    scriptEmail,
    '--admin-name',
    'Ada',
  ], password)
  expect(created.stderr).not.toContain(password)
  expect(created.stdout).not.toContain(password)
  expect(created.status).toBe(0)
  expect(created.stdout).toContain(`created tenant ${scriptSlug}`)

  const signedIn = await signIn(scriptEmail)
  expect(signedIn.cookie.toLowerCase()).toContain('httponly')
  expect(signedIn.cookie.toLowerCase()).toContain('samesite=lax')
  expect(signedIn.cookie.toLowerCase()).not.toContain('secure')

  const session = await getSession(signedIn.token)
  expect(session).toMatchObject({ user: { email: scriptEmail } })

  const logs = captureLogs()
  const seen = await runWithRequestId('req-slice-10', () =>
    withTenantFromSession(signedIn.headers, async ({ context, transaction }) => {
      logs.logger.info({ event: 'tenant-read' }, 'read settings')
      const selected = settingsRows.parse(await transaction.execute(sql`
        select default_locale, time_zone from app.tenant_settings
      `))
      return { tenantId: context.tenantId, rows: selected.rows }
    }))

  expect(seen.rows).toEqual([{ default_locale: 'hr', time_zone: 'Europe/Zagreb' }])
  expect(logs.lines()[0]).toMatchObject({
    request_id: 'req-slice-10',
    tenant_id: seen.tenantId,
    event: 'tenant-read',
  })

  const signedOut = await signOut(signedIn.token)
  expect(signedOut.toLowerCase()).toContain('httponly')
  expect(signedOut.toLowerCase()).toContain('samesite=lax')
  expect(signedOut.toLowerCase()).toContain('max-age=0')
  expect(await getSession(signedIn.token)).toBeNull()

  const unsigned = await withTenantFromSession(signedIn.headers, async () => 'still in')
    .catch(error => error)
  expect(unsigned).toBeInstanceOf(TenantAccessError)
  expect(handleLoggedError(logs.logger, unsigned, 'req-slice-10')).toEqual({
    statusCode: 401,
    message: 'Unauthorized',
    request_id: 'req-slice-10',
  })
})

it('the provisioning script refuses a duplicate slug or email', () => {
  const again = runScript([
    '--name',
    'Pilot',
    '--slug',
    scriptSlug,
    '--admin-email',
    'slice10-second@example.com',
    '--admin-name',
    'Bea',
  ], password)
  expect(again.status).toBe(1)
  expect(scriptOutput(again.stderr)).toContain('A tenant with this slug already exists.')
  expect(again.stdout).not.toContain('created tenant')
  expect(scriptOutput(again.stderr)).not.toContain(password)

  const sameEmail = runScript([
    '--name',
    'Other',
    '--slug',
    'slice10-other',
    '--admin-email',
    scriptEmail,
    '--admin-name',
    'Bea',
  ], password)
  expect(sameEmail.status).toBe(1)
  expect(scriptOutput(sameEmail.stderr)).toContain('A user with this email already exists.')
  // The message names the collision. It does not repeat the address.
  expect(scriptOutput(sameEmail.stderr)).not.toContain(scriptEmail)
  expect(scriptOutput(sameEmail.stderr)).not.toContain(password)
})

it('the provisioning script refuses a password argument', () => {
  const secret = 'slice10-argv-password'
  const result = runScript([
    '--name',
    'Pilot',
    '--slug',
    'slice10-argv',
    '--admin-email',
    'slice10-argv@example.com',
    '--admin-name',
    'Ada',
    '--password',
    secret,
  ], secret)
  expect(result.status).not.toBe(0)
  expect(scriptOutput(result.stderr)).toContain('Password must not be passed as an argument.')
  expect(result.stdout).not.toContain(secret)
  // pnpm reprints the command line on failure. The script's own lines do not.
  expect(scriptOutput(result.stderr)).not.toContain(secret)
})

it('the session cookie is Secure in production', async () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  const prod = createAuth(env)
  try {
    await createTenant({
      name: 'Prod',
      slug: 'slice10-prod',
      adminEmail: 'slice10-prod@example.com',
      adminName: 'Ada',
      password,
      authDatabaseUrl,
      migrateDatabaseUrl: ownerUrl,
    })
    const signedIn = await signIn('slice10-prod@example.com', prod)
    expect(signedIn.cookie).toContain('__Secure-')
    expect(signedIn.cookie.toLowerCase()).toContain('secure')
    expect(signedIn.cookie.toLowerCase()).toContain('httponly')
    expect(signedIn.cookie.toLowerCase()).toContain('samesite=lax')
  }
  finally {
    process.env.NODE_ENV = previous
    await prod.close()
  }
})

it('a signed-in user with no membership is forbidden', async () => {
  const created = await createTenant({
    name: 'No member',
    slug: 'slice10-nomember',
    adminEmail: 'slice10-nomember@example.com',
    adminName: 'Ada',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  await authPool.query('delete from auth.member where user_id = $1', [created.adminUserId])

  const signedIn = await signIn('slice10-nomember@example.com')
  const error = await withTenantFromSession(signedIn.headers, async () => 'allowed').catch(caught => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect((error as TenantAccessError).statusCode).toBe(403)
  const logs = captureLogs()
  expect(handleLoggedError(logs.logger, error, 'req-no-member')).toEqual({
    statusCode: 403,
    message: 'Forbidden',
    request_id: 'req-no-member',
  })
})

it('signing out from a foreign origin is refused, and the page-style POST still clears the cookie', async () => {
  await createTenant({
    name: 'Page sign-out',
    slug: 'slice10-page-signout',
    adminEmail: 'slice10-page-signout@example.com',
    adminName: 'Ada',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  const signedIn = await signIn('slice10-page-signout@example.com')
  const email = 'slice10-page-signout@example.com'

  // Body-less POST with the session cookie from an origin that is not
  // BETTER_AUTH_URL. Node's fetch forbids setting Origin, so this uses
  // node:http the way a browser would send a cross-site POST.
  const crossed = await rawSignOut(signedIn.token, {
    origin: 'https://evil.example',
    fetchSite: 'cross-site',
  })
  expect(crossed.status).toBe(403)
  expect(crossed.body).toContain('INVALID_ORIGIN')
  expect(await getSession(signedIn.token)).toMatchObject({ user: { email } })

  // body: {} is what the shell sends. Origin is this app. That POST
  // must still clear the cookie. Node fetch cannot set Origin, so this
  // is the same HTTP as the browser, not ofetch.
  const signedOut = await rawSignOut(signedIn.token, {
    origin: baseUrl,
    body: '{}',
    contentType: 'application/json',
  })
  expect(signedOut.status).toBe(200)
  const cookie = signedOut.setCookie.find(part => part.includes('session_token'))
  if (!cookie)
    throw new Error('sign-out did not clear the session cookie')
  expect(cookie.toLowerCase()).toContain('max-age=0')
  expect(await getSession(signedIn.token)).toBeNull()
})

it('a signed-in user removed from their tenant is forbidden by the session shell', async () => {
  const created = await createTenant({
    name: 'Removed member',
    slug: 'slice10-removed',
    adminEmail: 'slice10-removed@example.com',
    adminName: 'Ada',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  await authPool.query('delete from auth.member where user_id = $1', [created.adminUserId])

  const signedIn = await signIn('slice10-removed@example.com')
  const error = await readSessionShell(signedIn.headers).catch(caught => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })

  const app = createApp()
  app.use(sessionRoute)
  const response = await toWebHandler(app)(new Request(`${baseUrl}/api/session`, {
    headers: { cookie: signedIn.token },
  }))
  expect(response.status).toBe(403)
})

it('a user of tenant B cannot read or change tenant A rows through the session helper', async () => {
  const tenantA = await createTenant({
    name: 'Tenant A',
    slug: 'slice10-tenant-a',
    adminEmail: 'slice10-a@example.com',
    adminName: 'Ana',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  await createTenant({
    name: 'Tenant B',
    slug: 'slice10-tenant-b',
    adminEmail: 'slice10-b@example.com',
    adminName: 'Boris',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })

  const signedIn = await signIn('slice10-b@example.com')
  const logs = captureLogs()
  const seenByB = await runWithRequestId('req-tenant-b', () =>
    withTenantFromSession(signedIn.headers, async ({ context, transaction }) => {
      const updated = settingsRows.parse(await transaction.execute(sql`
        update app.tenant_settings set default_locale = 'en'
      `))
      const selected = settingsRows.parse(await transaction.execute(sql`
        select default_locale, time_zone from app.tenant_settings
      `))
      logs.logger.info({ event: 'tenant-b' }, 'read settings')
      return { tenantId: context.tenantId, rows: selected.rows, updated: updated.rowCount }
    }))

  expect(seenByB.updated).toBe(1)
  expect(seenByB.rows).toEqual([{ default_locale: 'en', time_zone: 'Europe/Zagreb' }])
  expect(seenByB.tenantId).not.toBe(tenantA.tenantId)
  expect(logs.lines()[0]).toMatchObject({
    request_id: 'req-tenant-b',
    tenant_id: seenByB.tenantId,
  })

  const signedInA = await signIn('slice10-a@example.com')
  const seenByA = await withTenantFromSession(signedInA.headers, async ({ context, transaction }) => {
    const selected = settingsRows.parse(await transaction.execute(sql`
      select default_locale, time_zone from app.tenant_settings
    `))
    return { tenantId: context.tenantId, rows: selected.rows }
  })
  expect(seenByA.tenantId).toBe(tenantA.tenantId)
  expect(seenByA.rows).toEqual([{ default_locale: 'hr', time_zone: 'Europe/Zagreb' }])
})

it('shows the gate and no tenant data until a person with two working companies chooses', async () => {
  const alpha = await createTenant({
    name: 'Gate Alpha',
    slug: 'slice10-gate-a',
    adminEmail: 'slice10-gate@example.com',
    adminName: 'Ada Gate',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  const beta = await createTenant({
    name: 'Gate Beta',
    slug: 'slice10-gate-b',
    adminEmail: 'slice10-gate-b@example.com',
    adminName: 'Boris Beta',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  const closed = await createTenant({
    name: 'Gate Closed',
    slug: 'slice10-gate-off',
    adminEmail: 'slice10-gate-off@example.com',
    adminName: 'Cara Closed',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  await ownerPool.query(
    `insert into app.clients (tenant_id, name, kind) values ($1, $2, 'agency')`,
    [alpha.tenantId, gateSecretClient],
  )

  const alone = await signIn('slice10-gate@example.com')
  const opened = await readSessionShell(alone.headers)
  expect(opened.tenantId).toBe(alpha.tenantId)
  expect(opened.role).toBe('admin')

  await insertMembership(authPool, beta.tenantId, alpha.adminUserId, 'driver')
  await insertMembership(authPool, closed.tenantId, alpha.adminUserId, 'dispatcher')
  await ownerPool.query(
    'insert into platform.tenant_account (organization_id, suspended_at) values ($1, now())',
    [closed.tenantId],
  )

  let ran = false
  const refused = await withTenantFromSession(alone.headers, async () => {
    ran = true
    return 'tenant-data'
  }).catch(caught => caught)
  expect(ran).toBe(false)
  expect(refused).toBeInstanceOf(TenantAccessError)
  expect(refused).toMatchObject({ statusCode: 409 })

  const app = createApp()
  app.use(sessionRoute)
  const response = await toWebHandler(app)(new Request(`${baseUrl}/api/session`, {
    headers: { cookie: alone.token },
  }))
  expect(response.status).toBe(409)
  const body = await response.text()
  expect(body).not.toContain(gateSecretClient)
  expect(body).not.toContain(alpha.tenantId)

  const choices = await listTenantChoices(alone.headers)
  expect(choices.choices).toEqual([
    { tenantId: alpha.tenantId, tenantName: 'Gate Alpha', role: 'admin' },
    { tenantId: beta.tenantId, tenantName: 'Gate Beta', role: 'driver' },
  ])
  expect(JSON.stringify(choices)).not.toContain(gateSecretClient)
  expect(JSON.stringify(choices)).not.toContain('Gate Closed')
  await expect(platformActorFromSession(alone.headers)).rejects.toMatchObject({ statusCode: 403 })

  // Suspending Beta leaves Alpha. The gate stays hidden, and Closed stays absent.
  await ownerPool.query(
    'insert into platform.tenant_account (organization_id, suspended_at) values ($1, now())',
    [beta.tenantId],
  )
  expect(await readSessionShell(alone.headers)).toMatchObject({ tenantId: alpha.tenantId, role: 'admin' })
  expect((await listTenantChoices(alone.headers)).choices.map(choice => choice.tenantId)).toEqual([alpha.tenantId])
  await ownerPool.query(
    'insert into platform.tenant_account (organization_id, suspended_at) values ($1, now())',
    [alpha.tenantId],
  )
  await expect(readSessionShell(alone.headers)).rejects.toMatchObject({ statusCode: 403 })
  await ownerPool.query('delete from platform.tenant_account where organization_id = any($1::text[])', [[alpha.tenantId, beta.tenantId]])
  await expect(readSessionShell(alone.headers)).rejects.toMatchObject({ statusCode: 409 })

  await chooseActiveTenant(alone.headers, beta.tenantId)
  const asDriver = await readSessionShell(alone.headers)
  expect(asDriver).toMatchObject({ tenantId: beta.tenantId, role: 'driver' })
  await expect(listMembers(alone.headers)).rejects.toMatchObject({ statusCode: 403 })
  await expect(readAuditLog(alone.headers)).rejects.toMatchObject({ statusCode: 403 })
  await expect(listUpcomingRides(alone.headers)).resolves.toMatchObject({ rides: [] })
  // The choice route is not the profile switch. This session already has Beta.
  await expect(chooseActiveTenant(alone.headers, alpha.tenantId)).rejects.toMatchObject({ statusCode: 403 })
  expect((await readSessionShell(alone.headers)).tenantId).toBe(beta.tenantId)

  await signOut(alone.token)
  const office = await signIn('slice10-gate@example.com')
  await chooseActiveTenant(office.headers, alpha.tenantId)
  const asAdmin = await readSessionShell(office.headers)
  expect(asAdmin).toMatchObject({ tenantId: alpha.tenantId, role: 'admin' })
  await expect(listUpcomingRides(office.headers)).rejects.toMatchObject({ statusCode: 403 })
  const members = await listMembers(office.headers)
  expect(members.members.map(member => member.userId)).toEqual([alpha.adminUserId])
  await expect(readAuditLog(office.headers)).resolves.toMatchObject({ entries: expect.any(Array) })

  expect(await sessionOrganizationIds(alpha.adminUserId)).toEqual([alpha.tenantId])
  const signedOut = await signOut(office.token)
  expect(signedOut.toLowerCase()).toContain('max-age=0')
  const again = await signIn('slice10-gate@example.com')
  await expect(readSessionShell(again.headers)).rejects.toMatchObject({ statusCode: 409 })
  expect(await sessionOrganizationIds(alpha.adminUserId)).toEqual([null])

  await chooseActiveTenant(again.headers, alpha.tenantId)
  const changed = await changePassword(again.token, password, `${password}-2`)
  expect(changed.status).toBe(200)
  const kept = sessionToken(changed) ?? again.token
  await changed.arrayBuffer()
  await expect(readSessionShell(new Headers({ cookie: kept }))).rejects.toMatchObject({ statusCode: 409 })
  const afterChange = await sessionOrganizationIds(alpha.adminUserId)
  expect(afterChange.length).toBeGreaterThan(0)
  expect(afterChange.every(id => id === null)).toBe(true)
})

it('switches to another working company, and a save stays on that company', async () => {
  const alpha = await createTenant({
    name: 'Switch Alpha',
    slug: 'slice10-switch-a',
    adminEmail: 'slice10-switch@example.com',
    adminName: 'Ada Switch',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  const beta = await createTenant({
    name: 'Switch Beta',
    slug: 'slice10-switch-b',
    adminEmail: 'slice10-switch-b@example.com',
    adminName: 'Boris Switch',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  await insertMembership(authPool, beta.tenantId, alpha.adminUserId, 'driver')
  await ownerPool.query(
    `insert into app.clients (tenant_id, name, kind) values ($1, $2, 'agency')`,
    [alpha.tenantId, switchAlphaSecret],
  )

  const signedIn = await signIn('slice10-switch@example.com')
  // Two companies and no active organization is the gate. The switch is not that choice.
  await expect(readSessionShell(signedIn.headers)).rejects.toMatchObject({ statusCode: 409 })
  await expect(switchActiveTenant(signedIn.headers, alpha.tenantId)).rejects.toMatchObject({ statusCode: 403 })
  await expect(readSessionShell(signedIn.headers)).rejects.toMatchObject({ statusCode: 409 })

  await chooseActiveTenant(signedIn.headers, alpha.tenantId)
  expect((await readSessionShell(signedIn.headers)).role).toBe('admin')
  await expect(switchActiveTenant(signedIn.headers, '00000000-0000-4000-8000-0000000000ff')).rejects.toMatchObject({ statusCode: 403 })
  expect((await readSessionShell(signedIn.headers)).tenantId).toBe(alpha.tenantId)
  // The choice route stays the first choice. A session that already has a company uses the switch.
  await expect(chooseActiveTenant(signedIn.headers, beta.tenantId)).rejects.toMatchObject({ statusCode: 403 })

  await switchActiveTenant(signedIn.headers, beta.tenantId)
  const asDriver = await readSessionShell(signedIn.headers)
  expect(asDriver).toMatchObject({ tenantId: beta.tenantId, role: 'driver' })
  await expect(listMembers(signedIn.headers)).rejects.toMatchObject({ statusCode: 403 })
  await expect(readAuditLog(signedIn.headers)).rejects.toMatchObject({ statusCode: 403 })
  await expect(listUpcomingRides(signedIn.headers)).resolves.toMatchObject({ rides: [] })
  const seen = await withTenantFromSession(signedIn.headers, async ({ context, transaction }) => {
    const selected = z.object({ rows: z.array(z.object({ name: z.string() })) }).parse(
      await transaction.execute(sql`select name from app.clients`),
    )
    return { tenantId: context.tenantId, names: selected.rows.map(row => row.name) }
  })
  expect(seen.tenantId).toBe(beta.tenantId)
  expect(seen.names).not.toContain(switchAlphaSecret)

  const stolen = await withTenantFromSession(signedIn.headers, async ({ transaction }) => {
    await transaction.execute(sql`
      insert into app.clients (tenant_id, name, kind)
      values (${alpha.tenantId}::uuid, ${switchStolen}, 'agency')
    `)
  }).then(() => null, (error: unknown) => error)
  expect(stolen).not.toBeNull()
  expect((await ownerPool.query('select 1 from app.clients where name = $1', [switchStolen])).rowCount).toBe(0)

  await withTenantFromSession(signedIn.headers, async ({ context, transaction }) => {
    await transaction.execute(sql`
      insert into app.clients (tenant_id, name, kind)
      values (${context.tenantId}::uuid, ${switchBetaOwn}, 'agency')
    `)
  })
  const owned = await ownerPool.query<{ tenant_id: string }>(
    'select tenant_id from app.clients where name = $1',
    [switchBetaOwn],
  )
  expect(owned.rows.map(row => row.tenant_id)).toEqual([beta.tenantId])

  // Switching to the company that is already active stays there.
  await switchActiveTenant(signedIn.headers, beta.tenantId)
  expect((await readSessionShell(signedIn.headers)).tenantId).toBe(beta.tenantId)

  const app = createApp()
  app.use(tenantSwitchRoute)
  const refusedBody = await toWebHandler(app)(new Request(`${baseUrl}/api/tenant-switch`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cookie': signedIn.token,
    },
    body: JSON.stringify({ tenantId: 'not-a-company' }),
  }))
  expect(refusedBody.status).toBe(400)
  const switched = await toWebHandler(app)(new Request(`${baseUrl}/api/tenant-switch`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cookie': signedIn.token,
    },
    body: JSON.stringify({ tenantId: alpha.tenantId }),
  }))
  expect(switched.status).toBe(200)
  expect(await readSessionShell(signedIn.headers)).toMatchObject({ tenantId: alpha.tenantId, role: 'admin' })
  await expect(listMembers(signedIn.headers)).resolves.toMatchObject({ members: expect.any(Array) })
  await expect(listUpcomingRides(signedIn.headers)).rejects.toMatchObject({ statusCode: 403 })
  const hidden = await withTenantFromSession(signedIn.headers, async ({ transaction }) => {
    const selected = z.object({ rows: z.array(z.object({ name: z.string() })) }).parse(
      await transaction.execute(sql`select name from app.clients`),
    )
    return selected.rows.map(row => row.name)
  })
  expect(hidden).toContain(switchAlphaSecret)
  expect(hidden).not.toContain(switchBetaOwn)

  await ownerPool.query(
    'insert into platform.tenant_account (organization_id, suspended_at) values ($1, now())',
    [beta.tenantId],
  )
  await expect(switchActiveTenant(signedIn.headers, beta.tenantId)).rejects.toMatchObject({ statusCode: 403 })
  expect((await readSessionShell(signedIn.headers)).tenantId).toBe(alpha.tenantId)
  expect((await listTenantChoices(signedIn.headers)).choices.map(choice => choice.tenantId)).toEqual([alpha.tenantId])
})

it('keeps no-access when the active membership is removed, then opens the only company on the next sign-in', async () => {
  const kept = await createTenant({
    name: 'Gate Kept',
    slug: 'slice10-gate-left',
    adminEmail: 'slice10-gate-left@example.com',
    adminName: 'Ada Kept',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  const other = await createTenant({
    name: 'Gate Other',
    slug: 'slice10-gate-gone',
    adminEmail: 'slice10-gate-gone@example.com',
    adminName: 'Boris Other',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  await insertMembership(authPool, other.tenantId, kept.adminUserId, 'driver')
  const signedIn = await signIn('slice10-gate-left@example.com')
  await expect(readSessionShell(signedIn.headers)).rejects.toMatchObject({ statusCode: 409 })
  await chooseActiveTenant(signedIn.headers, kept.tenantId)
  expect((await readSessionShell(signedIn.headers)).tenantId).toBe(kept.tenantId)

  await authPool.query(
    'delete from auth.member where user_id = $1 and organization_id = $2',
    [kept.adminUserId, kept.tenantId],
  )
  await expect(readSessionShell(signedIn.headers)).rejects.toMatchObject({ statusCode: 403 })
  await expect(withTenantFromSession(signedIn.headers, async () => 'rows')).rejects.toMatchObject({ statusCode: 403 })

  await signOut(signedIn.token)
  const next = await signIn('slice10-gate-left@example.com')
  const shell = await readSessionShell(next.headers)
  expect(shell).toMatchObject({ tenantId: other.tenantId, role: 'driver' })
})

it('opens the invited company because that session already has it active', async () => {
  const home = await createTenant({
    name: 'Invite Home',
    slug: 'slice10-invite-home',
    adminEmail: 'slice10-invite-home@example.com',
    adminName: 'Ada Home',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  const invited = await createTenant({
    name: 'Invite New',
    slug: 'slice10-invite-new',
    adminEmail: 'slice10-invite-new@example.com',
    adminName: 'Boris New',
    password,
    authDatabaseUrl,
    migrateDatabaseUrl: ownerUrl,
  })
  const person = await signIn('slice10-invite-home@example.com')
  expect((await readSessionShell(person.headers)).tenantId).toBe(home.tenantId)
  const inviter = await signIn('slice10-invite-new@example.com')
  const invitationId = await createInvitation(currentAuth(), inviter.headers, {
    email: 'slice10-invite-home@example.com',
    role: 'dispatcher',
    organizationId: invited.tenantId,
  })
  await acceptInvitation(currentAuth(), { invitationId }, person.headers)
  const shell = await readSessionShell(person.headers)
  expect(shell).toMatchObject({ tenantId: invited.tenantId, role: 'dispatcher' })
})

/** pnpm's lifecycle line repeats argv. The script's own text is what we assert. */
function scriptOutput(stderr: string): string {
  return stderr
    .split('\n')
    .filter(line => line !== '' && !line.startsWith('$ ') && !line.startsWith('[ELIFECYCLE]'))
    .join('\n')
}

function runScript(args: string[], stdinPassword: string) {
  return spawnSync('pnpm', ['tenant:create', '--', ...args], {
    input: `${stdinPassword}\n`,
    encoding: 'utf8',
    cwd: process.cwd(),
  })
}

async function signIn(email: string, handle: ReturnType<typeof createAuth> = currentAuth()) {
  const response = await handle.auth.handler(new Request(`${baseUrl}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'origin': baseUrl,
    },
    body: JSON.stringify({ email, password }),
  }))
  expect(response.status, await response.clone().text()).toBe(200)
  const cookie = response.headers.getSetCookie().find(part => part.includes('session_token'))
  if (!cookie)
    throw new Error('sign-in did not set a session cookie')
  const token = cookie.split(';')[0] ?? ''
  const headers = new Headers({ cookie: token })
  return { cookie, token, headers }
}

/**
 * The shell posts sign-out with ofetch (`body: {}`). This helper speaks
 * HTTP against `server/api/auth/[...all].ts` on `toNodeListener` so Origin
 * is the header a browser would send. undici and ofetch cannot set Origin.
 */
function rawSignOut(token: string, init: {
  origin: string
  fetchSite?: 'same-origin' | 'cross-site'
  body?: string
  contentType?: string
}): Promise<{ status: number, body: string, setCookie: string[] }> {
  const url = new URL('/api/auth/sign-out', authOrigin)
  const payload = init.body
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: {
        origin: init.origin,
        cookie: token,
        ...(init.contentType ? { 'content-type': init.contentType } : {}),
        ...(init.fetchSite ? { 'sec-fetch-site': init.fetchSite } : {}),
        ...(payload !== undefined ? { 'content-length': Buffer.byteLength(payload) } : {}),
      },
    }, (res: IncomingMessage) => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString('utf8'),
          setCookie: res.headers['set-cookie'] ?? [],
        })
      })
    })
    req.on('error', reject)
    if (payload !== undefined)
      req.write(payload)
    req.end()
  })
}

async function sessionOrganizationIds(userId: string): Promise<(string | null)[]> {
  const result = await authPool.query<{ active_organization_id: string | null }>(
    'select active_organization_id from auth.session where user_id = $1 order by created_at',
    [userId],
  )
  return result.rows.map(row => row.active_organization_id)
}

async function changePassword(token: string, current: string, next: string): Promise<Response> {
  return currentAuth().auth.handler(new Request(`${baseUrl}/api/auth/change-password`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'origin': baseUrl,
      'cookie': token,
    },
    body: JSON.stringify({
      currentPassword: current,
      newPassword: next,
      revokeOtherSessions: true,
    }),
  }))
}

function sessionToken(response: Response): string | undefined {
  const setCookie = response.headers.getSetCookie().find(part => part.includes('session_token'))
  const token = setCookie?.split(';')[0]
  if (!token || token.endsWith('='))
    return undefined
  return token
}

async function signOut(token: string): Promise<string> {
  const response = await currentAuth().auth.handler(new Request(`${baseUrl}/api/auth/sign-out`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'origin': baseUrl,
      'cookie': token,
    },
  }))
  expect(response.status).toBe(200)
  const cookie = response.headers.getSetCookie().find(part => part.includes('session_token'))
  if (!cookie)
    throw new Error('sign-out did not clear the session cookie')
  return cookie
}

async function getSession(token: string): Promise<{ user: { email: string } } | null> {
  const response = await currentAuth().auth.handler(new Request(`${baseUrl}/api/auth/get-session`, {
    headers: {
      origin: baseUrl,
      cookie: token,
    },
  }))
  expect(response.status).toBe(200)
  const body: unknown = await response.json()
  if (body === null)
    return null
  return z.object({
    user: z.object({ email: z.string() }),
  }).parse(body)
}

async function removeFixture(slug: string, email: string) {
  const owner = await ownerPool.connect()
  try {
    await owner.query(
      `delete from app.clients
       where name = any($2::text[])
          or tenant_id::text in (select id from auth.organization where slug = $1)`,
      [slug, fixtureClientNames],
    )
    await owner.query(
      `delete from app.tenant_settings
       where tenant_id::text in (select id from auth.organization where slug = $1)`,
      [slug],
    )
  }
  finally {
    owner.release()
  }

  const client = await authPool.connect()
  try {
    await client.query('begin')
    await client.query(
      `delete from auth.session where user_id in (select id from auth."user" where lower(email) = $1)`,
      [email],
    )
    await client.query(
      `delete from auth.account where user_id in (select id from auth."user" where lower(email) = $1)`,
      [email],
    )
    await client.query(
      `delete from auth.member
       where organization_id in (select id from auth.organization where slug = $1)
          or user_id in (select id from auth."user" where lower(email) = $2)`,
      [slug, email],
    )
    await client.query(
      `delete from auth.invitation where organization_id in (select id from auth.organization where slug = $1)`,
      [slug],
    )
    await client.query('delete from auth.organization where slug = $1', [slug])
    await client.query('delete from auth."user" where lower(email) = $1', [email])
    await client.query('commit')
  }
  catch (error) {
    await client.query('rollback')
    throw error
  }
  finally {
    client.release()
  }
}
