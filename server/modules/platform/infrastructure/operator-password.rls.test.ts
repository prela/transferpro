import { spawnSync } from 'node:child_process'
import { loadEnvFile } from 'node:process'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { closeTenantRuntime, handleAuthRequest } from '../../tenancy'
import { createSuperadmin } from './operator'

/**
 * The three operator scripts. A common password exits 1 with one sentence,
 * does not echo the password, and writes nothing.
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
const authUrl = required('BETTER_AUTH_URL')
const common = 'qwertyui'
const keptEmail = 't7-kept@example.test'
const keptPassword = 't7-kept-password'

const authPool = new pg.Pool({ connectionString: authDatabaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateDatabaseUrl })

beforeAll(async () => {
  await forget()
})

afterAll(async () => {
  await forget()
  await closeTenantRuntime()
  await authPool.end()
  await ownerPool.end()
})

it('tenant:create refuses a common password and writes nothing', async () => {
  const email = 't7-tenant@example.test'
  const slug = 't7-common'
  const result = runScript('tenant:create', [
    '--name',
    'Pilot',
    '--slug',
    slug,
    '--admin-email',
    email,
    '--admin-name',
    'Admin',
  ], common)
  expect(result.status).toBe(1)
  expect(scriptOutput(result.stderr)).toBe('Password is too common.')
  expect(result.stdout).not.toContain(common)
  expect(result.stderr).not.toContain(common)
  expect(result.stdout).not.toContain('created tenant')
  expect(await count('select count(*)::int as n from auth.organization where slug = $1', [slug])).toBe(0)
  expect(await count('select count(*)::int as n from auth."user" where lower(email) = $1', [email])).toBe(0)
})

it('superadmin:create refuses a common password and writes nothing', async () => {
  const email = 't7-owner@example.test'
  const result = runScript('superadmin:create', [
    '--name',
    'Owner',
    '--email',
    email,
  ], common)
  expect(result.status).toBe(1)
  expect(scriptOutput(result.stderr)).toBe('Password is too common.')
  expect(result.stdout).not.toContain(common)
  expect(result.stderr).not.toContain(common)
  expect(result.stdout).not.toContain('created platform owner')
  expect(await count('select count(*)::int as n from auth."user" where lower(email) = $1', [email])).toBe(0)
})

it('superadmin:password refuses a common password and keeps the old one', async () => {
  await createSuperadmin({
    name: 'Owner',
    email: keptEmail,
    password: keptPassword,
    migrateDatabaseUrl,
  })
  const before = await passwordHash(keptEmail)
  const result = runScript('superadmin:password', ['--email', keptEmail], common)
  expect(result.status).toBe(1)
  expect(scriptOutput(result.stderr)).toBe('Password is too common.')
  expect(result.stdout).not.toContain(common)
  expect(result.stderr).not.toContain(common)
  expect(result.stderr).not.toContain(keptPassword)
  expect(result.stdout).not.toContain('set platform owner password')
  expect(await passwordHash(keptEmail)).toBe(before)
  expect(await signInStatus(keptEmail, keptPassword)).toBe(200)
  expect(await signInStatus(keptEmail, common)).toBe(401)
})

function runScript(script: string, args: string[], stdinPassword: string) {
  return spawnSync('pnpm', [script, '--', ...args], {
    input: `${stdinPassword}\n`,
    encoding: 'utf8',
    cwd: process.cwd(),
  })
}

/** pnpm's lifecycle line repeats argv. The script's own text is what we assert. */
function scriptOutput(stderr: string): string {
  return stderr
    .split('\n')
    .filter(line => line !== '' && !line.startsWith('$ ') && !line.startsWith('[ELIFECYCLE]'))
    .join('\n')
}

async function count(sql: string, values: readonly string[]): Promise<number> {
  const result = await authPool.query<{ n: number }>(sql, [...values])
  return result.rows[0]?.n ?? 0
}

async function passwordHash(email: string): Promise<string> {
  const result = await authPool.query<{ password: string }>(
    `select account.password
     from auth.account as account
     join auth."user" as account_user on account_user.id = account.user_id
     where lower(account_user.email) = $1 and account.provider_id = 'credential'`,
    [email],
  )
  const hash = result.rows[0]?.password
  if (!hash)
    throw new Error('credential is missing')
  return hash
}

async function signInStatus(email: string, secret: string): Promise<number> {
  const response = await handleAuthRequest(new Request(new URL('/api/auth/sign-in/email', authUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'origin': authUrl },
    body: JSON.stringify({ email, password: secret }),
  }))
  await response.arrayBuffer()
  return response.status
}

async function forget(): Promise<void> {
  const owner = await ownerPool.connect()
  const auth = await authPool.connect()
  try {
    await owner.query('begin')
    await owner.query(`delete from app.tenant_settings where tenant_id::text in (
      select id from auth.organization where slug = 't7-common'
    )`)
    await owner.query(`delete from platform.superadmin where user_id in (
      select id from auth."user" where email like 't7-%@example.test'
    )`)
    await owner.query('commit')
    await auth.query('begin')
    await auth.query(`delete from auth.session where user_id in (
      select id from auth."user" where email like 't7-%@example.test'
    )`)
    await auth.query(`delete from auth.member where user_id in (
      select id from auth."user" where email like 't7-%@example.test'
    )`)
    await auth.query(`delete from auth."user" where email like 't7-%@example.test'`)
    await auth.query(`delete from auth.organization where slug = 't7-common'`)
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
}
