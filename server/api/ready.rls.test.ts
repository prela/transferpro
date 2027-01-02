import { loadEnvFile } from 'node:process'
import pg from 'pg'
import { expect, it } from 'vitest'
import { assertMigrationCounts, assertReady, bundledMigrationCount, parseAppEnv } from '../core/index'

/**
 * Readiness against the local roles. The handler is the HTTP seam.
 * A closed port and the migrator URL are the two ways the probe fails:
 * no connection, and a connection that must not serve traffic.
 */
loadEnvFile('.env')
loadEnvFile('.env.migrate')

const ownerUrl = process.env.DATABASE_MIGRATE_URL
if (!ownerUrl)
  throw new Error('DATABASE_MIGRATE_URL is required (the transferpro_owner role)')

// The probe parses the process the way boot does. The migrator URL was
// copied above; the app env must not still be holding it. ADR-0043.
delete process.env.DATABASE_MIGRATE_URL
const healthy = parseAppEnv(process.env)
const handler = (await import('./ready.get')).default

it('returns ok when the runtime roles can use the database', async () => {
  await expect(handler({} as never)).resolves.toEqual({ status: 'ok' })
})

it('returns 503 when the database is unreachable', async () => {
  await expect(assertReady({
    ...healthy,
    DATABASE_URL: 'postgres://transferpro_app:unused@127.0.0.1:1/transferpro',
  })).rejects.toMatchObject({ statusCode: 503, message: 'Not ready' })
})

it('returns 503 when a runtime URL is the migrator role', async () => {
  await expect(assertReady({
    ...healthy,
    DATABASE_URL: ownerUrl,
  })).rejects.toMatchObject({ statusCode: 503, message: 'Not ready' })
})

/**
 * Grant seam: the app role may count applied migrations and nothing else
 * on schema drizzle. Auth, queue, and platform stay without USAGE.
 */
async function withRole<T>(url: string, run: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: url, max: 1 })
  try {
    return await run(pool)
  }
  finally {
    await pool.end()
  }
}

it('lets the app role count applied migrations and refuses every other runtime role', async () => {
  const applied = await withRole(healthy.DATABASE_URL, async (pool) => {
    const result = await pool.query<{ n: number }>(
      'select count(*)::int as n from drizzle.__drizzle_migrations',
    )
    return result.rows[0]?.n
  })
  expect(applied).toBe(bundledMigrationCount)

  for (const url of [healthy.AUTH_DATABASE_URL, healthy.QUEUE_DATABASE_URL, healthy.PLATFORM_DATABASE_URL]) {
    await expect(withRole(url, pool => pool.query(
      'select count(*)::int as n from drizzle.__drizzle_migrations',
    ))).rejects.toMatchObject({ code: '42501' })
  }
})

it('refuses the app role writing the migration journal', async () => {
  const privileges = await withRole(healthy.DATABASE_URL, async (pool) => {
    const result = await pool.query<{
      insert: boolean
      update: boolean
      delete: boolean
      truncate: boolean
    }>(`
      select
        has_table_privilege(current_user, 'drizzle.__drizzle_migrations', 'INSERT') as insert,
        has_table_privilege(current_user, 'drizzle.__drizzle_migrations', 'UPDATE') as update,
        has_table_privilege(current_user, 'drizzle.__drizzle_migrations', 'DELETE') as delete,
        has_table_privilege(current_user, 'drizzle.__drizzle_migrations', 'TRUNCATE') as truncate
    `)
    return result.rows[0]
  })
  expect(privileges).toEqual({
    insert: false,
    update: false,
    delete: false,
    truncate: false,
  })
})

it('returns 503 when the live database is behind the bundled journal', async () => {
  const applied = await withRole(healthy.DATABASE_URL, async (pool) => {
    const result = await pool.query<{ n: number }>(
      'select count(*)::int as n from drizzle.__drizzle_migrations',
    )
    return result.rows[0]?.n ?? 0
  })
  // One more bundled than applied is the gap a skipped migrate leaves.
  let error: unknown
  try {
    assertMigrationCounts(applied, applied + 1)
  }
  catch (caught) {
    error = caught
  }
  expect(error).toMatchObject({ statusCode: 503, message: 'Not ready' })
})

it('returns ok when applied migrations equal the bundled journal', async () => {
  await expect(handler({} as never)).resolves.toEqual({ status: 'ok' })
  await expect(assertReady(healthy)).resolves.toBeUndefined()
})

it('returns ok when the database is ahead of the bundled journal', async () => {
  const applied = await withRole(healthy.DATABASE_URL, async (pool) => {
    const result = await pool.query<{ n: number }>(
      'select count(*)::int as n from drizzle.__drizzle_migrations',
    )
    return result.rows[0]?.n ?? 0
  })
  expect(() => assertMigrationCounts(applied, Math.max(0, applied - 1))).not.toThrow()
})
