import type { JobQueue, ScheduledJob } from '../../../core/index'
import { loadEnvFile } from 'node:process'
import pg from 'pg'
import { afterAll, expect, it } from 'vitest'
import { captureLogs } from '../../../core/testing'
import { FLIGHT_LANDING_TICK, registerFlightLanding } from './flight-landing-worker'

loadEnvFile('.env')
loadEnvFile('.env.migrate')

/**
 * Seam: `app.tenants_due_flight_landing` decides whether the flight-status
 * cycle fetches. The worker asks that function, then fetches only when the
 * list is not empty. A fake list cannot prove a pickup past the window is
 * left out.
 */

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl)
  throw new Error('DATABASE_URL is required (the transferpro_app role)')

const migrateUrl = process.env.DATABASE_MIGRATE_URL
if (!migrateUrl)
  throw new Error('DATABASE_MIGRATE_URL is required (the transferpro_owner role)')

const pool = new pg.Pool({ connectionString: databaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateUrl })

const askedAt = new Date('2026-10-11T12:00:00.000Z')
const hourMs = 60 * 60 * 1000
// One millisecond past the inclusive edge. Exactly six hours is still due.
const pastPickup = new Date(askedAt.getTime() - 6 * hourMs - 1)
const exactPickup = new Date(askedAt.getTime() - 6 * hourMs)
const aheadPickup = new Date(askedAt.getTime() + 12 * hourMs)

const tenantPast = crypto.randomUUID()
const tenantExact = crypto.randomUUID()
const tenantAhead = crypto.randomUUID()
const tenants = [tenantPast, tenantExact, tenantAhead]

afterAll(async () => {
  await ownerPool.query('delete from app.rides where tenant_id = any($1::uuid[])', [tenants])
  await ownerPool.query('delete from app.transfers where tenant_id = any($1::uuid[])', [tenants])
  await ownerPool.query('delete from app.locations where tenant_id = any($1::uuid[])', [tenants])
  await ownerPool.query('delete from app.clients where tenant_id = any($1::uuid[])', [tenants])
  await pool.end()
  await ownerPool.end()
})

async function withTenant<T>(
  tenantId: string,
  run: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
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

/** One unassigned airport Ride, landing time empty, designator present. */
async function seedAirportRide(tenantId: string, pickupAt: Date): Promise<void> {
  await withTenant(tenantId, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Agencija Prozor', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind, iata) values ('Zracna luka Prozor', 'airport', 'XMP') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Hotel Prozor', 'hotel') returning id`,
    )
    const transfer = await client.query<{ id: string }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, flight_number, price, payment,
        airport_mark, luggage_count, child_seat_count, external_id
      ) values ($1, $2, $3, $4, 1, 'Ana Anić', 'OU 384', 10, 'cash', true, 0, 0, gen_random_uuid()::text)
      returning id`,
      [clientRow.rows[0]?.id, pickupAt, start.rows[0]?.id, end.rows[0]?.id],
    )
    await client.query(
      `insert into app.rides (transfer_id, state) values ($1, 'unassigned')`,
      [transfer.rows[0]?.id],
    )
  })
}

async function dueTenantIds(at: Date): Promise<string[]> {
  const listed = await pool.query<{ tenant_id: string }>(
    'select tenant_id from app.tenants_due_flight_landing($1)',
    [at],
  )
  return listed.rows.map(row => row.tenant_id)
}

it('leaves out a pickup more than 6 hours past, keeps the edges, and the cycle makes no request', async () => {
  await seedAirportRide(tenantPast, pastPickup)
  await seedAirportRide(tenantExact, exactPickup)
  await seedAirportRide(tenantAhead, aheadPickup)

  const due = await dueTenantIds(askedAt)
  expect(due).not.toContain(tenantPast)
  expect(due).toContain(tenantExact)
  expect(due).toContain(tenantAhead)

  const calls: unknown[] = []
  let onTick: ((job: ScheduledJob, publish: (tenantId: string, name: string, data: unknown) => Promise<void>) => Promise<void>) | undefined
  const queue: JobQueue = {
    async enqueue() {},
    async handleNext() {
      return null
    },
    async schedule() {},
    async workScheduled(_name, handle) {
      onTick = handle
    },
    async work() {},
    async close() {},
  }
  await registerFlightLanding(queue, {
    log: captureLogs().logger,
    status: {
      coveredAirports: ['XMP'],
      oneAddressPerDay: false,
      async fetch(query) {
        calls.push(query)
        return []
      },
    },
    notices: {
      async notifyArrivalMoved() {},
      async notifyFlightWillNotArrive() {},
    },
    now: () => askedAt,
    // The schedule's own query. Only this Tenant can cause a request here,
    // so another due Tenant in the database cannot hide a fetch.
    async listTenantIds(at) {
      const ids = await dueTenantIds(at)
      return ids.filter(id => id === tenantPast)
    },
  })
  const tick = onTick
  if (!tick)
    throw new Error('tick worker was not registered')
  await tick({ id: 'tick-1', name: FLIGHT_LANDING_TICK, data: {} }, async () => {})
  expect(calls).toEqual([])
})

it('keeps execute on the app role, and security definer with the fixed search path', async () => {
  const listing = await ownerPool.query<{
    prosecdef: boolean
    provolatile: string
    proconfig: string[] | null
    app: boolean
    auth: boolean
    platform: boolean
    queue: boolean
  }>(`
    select p.prosecdef,
           p.provolatile,
           p.proconfig,
           has_function_privilege('transferpro_app', 'app.tenants_due_flight_landing(timestamptz)', 'EXECUTE') as app,
           has_function_privilege('transferpro_auth', 'app.tenants_due_flight_landing(timestamptz)', 'EXECUTE') as auth,
           has_function_privilege('transferpro_platform', 'app.tenants_due_flight_landing(timestamptz)', 'EXECUTE') as platform,
           has_function_privilege('transferpro_queue', 'app.tenants_due_flight_landing(timestamptz)', 'EXECUTE') as queue
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app' and p.proname = 'tenants_due_flight_landing'
  `)
  expect(listing.rows).toEqual([{
    prosecdef: true,
    provolatile: 's',
    proconfig: ['search_path=pg_catalog, pg_temp'],
    app: true,
    auth: false,
    platform: false,
    queue: false,
  }])
})
