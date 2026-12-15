import { loadEnvFile } from 'node:process'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'

loadEnvFile('.env')
loadEnvFile('.env.migrate')

/**
 * RLS seam for the price list (ADR-0071). A fake cannot prove Tenant A
 * is hidden from Tenant B, or that membership cannot name another
 * Tenant's Location. The observation is the rows and the errors.
 */
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl)
  throw new Error('DATABASE_URL is required (the transferpro_app role)')

const migrateUrl = process.env.DATABASE_MIGRATE_URL
if (!migrateUrl)
  throw new Error('DATABASE_MIGRATE_URL is required (the transferpro_owner role)')

const pool = new pg.Pool({ connectionString: databaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateUrl })

const tenantA = 'a686a686-a686-4686-8686-a686a686a686'
const tenantB = 'b686b686-b686-4686-8686-b686b686b686'

beforeAll(async () => {
  const owner = await ownerPool.connect()
  try {
    await owner.query('delete from app.price_zone_membership where tenant_id in ($1, $2)', [tenantA, tenantB])
    await owner.query('delete from app.price_rows where tenant_id in ($1, $2)', [tenantA, tenantB])
    await owner.query('delete from app.price_zones where tenant_id in ($1, $2)', [tenantA, tenantB])
    await owner.query('delete from app.vehicle_classes where tenant_id in ($1, $2)', [tenantA, tenantB])
    await owner.query('delete from app.locations where tenant_id in ($1, $2)', [tenantA, tenantB])
  }
  finally {
    owner.release()
  }
})

afterAll(async () => {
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

it('forces row level security on the four price-list tables', async () => {
  const client = await pool.connect()
  try {
    const seen = await client.query<{ relname: string, relrowsecurity: boolean, relforcerowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'app'
         and c.relname in ('vehicle_classes', 'price_zones', 'price_zone_membership', 'price_rows')
       order by c.relname`,
    )
    expect(seen.rows).toEqual([
      { relname: 'price_rows', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'price_zone_membership', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'price_zones', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'vehicle_classes', relrowsecurity: true, relforcerowsecurity: true },
    ])
  }
  finally {
    client.release()
  }
})

it('tenant B cannot read or change Tenant A classes, zones, membership, or rows', async () => {
  const planted = await withTenant(tenantA, async (client) => {
    const vehicleClass = await client.query<{ id: string }>(
      `insert into app.vehicle_classes (name) values ('Estate') returning id`,
    )
    const zone = await client.query<{ id: string }>(
      `insert into app.price_zones (name) values ('Airport') returning id`,
    )
    const location = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Hotel Park', 'hotel') returning id`,
    )
    await client.query(
      `insert into app.price_zone_membership (zone_id, location_id) values ($1, $2)`,
      [zone.rows[0]?.id, location.rows[0]?.id],
    )
    await client.query(
      `insert into app.price_rows (from_zone_id, to_zone_id, vehicle_class_id, amount) values ($1, $1, $2, '15.00')`,
      [zone.rows[0]?.id, vehicleClass.rows[0]?.id],
    )
    return { classId: vehicleClass.rows[0]?.id, zoneId: zone.rows[0]?.id }
  })

  const seenByB = await withTenant(tenantB, async (client) => {
    const classes = await client.query('select id from app.vehicle_classes')
    const zones = await client.query('select id from app.price_zones')
    const membership = await client.query('select location_id from app.price_zone_membership')
    const rows = await client.query('select id from app.price_rows')
    const updated = await client.query(`update app.vehicle_classes set name = 'Changed'`)
    return {
      classes: classes.rows,
      zones: zones.rows,
      membership: membership.rows,
      rows: rows.rows,
      updated: updated.rowCount,
    }
  })
  expect(seenByB).toEqual({ classes: [], zones: [], membership: [], rows: [], updated: 0 })

  await expect(withTenant(tenantB, client =>
    client.query(`insert into app.vehicle_classes (tenant_id, name) values ($1, 'Other')`, [tenantA]))).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantB, client =>
    client.query(`insert into app.price_zones (tenant_id, name) values ($1, 'Other')`, [tenantA]))).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantB, client =>
    client.query(
      `insert into app.price_zone_membership (tenant_id, zone_id, location_id) values ($1, $2, $2)`,
      [tenantA, planted.zoneId],
    ))).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantB, client =>
    client.query(
      `insert into app.price_rows (tenant_id, from_zone_id, to_zone_id, vehicle_class_id, amount) values ($1, $2, $2, $3, '15.00')`,
      [tenantA, planted.zoneId, planted.classId],
    ))).rejects.toMatchObject({ code: '42501' })

  await expect(withTenant(tenantA, client => client.query('update app.vehicle_classes set tenant_id = $1', [tenantB]))).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantA, client => client.query('update app.price_zones set tenant_id = $1', [tenantB]))).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantA, client => client.query('delete from app.vehicle_classes'))).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantA, client => client.query('delete from app.price_zones'))).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantA, client => client.query('delete from app.price_rows'))).rejects.toMatchObject({ code: '42501' })

  const removed = await withTenant(tenantA, async (client) => {
    const deleted = await client.query('delete from app.price_zone_membership')
    const left = await client.query('select location_id from app.price_zone_membership')
    return { deleted: deleted.rowCount, left: left.rows }
  })
  expect(removed).toEqual({ deleted: 1, left: [] })
})

it('keeps one active class name ignoring case, one zone name as written, one location, and one active row', async () => {
  await expect(withTenant(tenantA, client =>
    client.query(`insert into app.vehicle_classes (name) values ('estate')`))).rejects.toMatchObject({ code: '23505' })
  await expect(withTenant(tenantA, client =>
    client.query(`insert into app.vehicle_classes (name) values (' Estate')`))).rejects.toMatchObject({ code: '23514' })
  await expect(withTenant(tenantA, client =>
    client.query(`insert into app.price_zones (name) values ('Airport')`))).rejects.toMatchObject({ code: '23505' })
  const otherCase = await withTenant(tenantA, async (client) => {
    const zone = await client.query<{ id: string }>(`insert into app.price_zones (name) values ('airport') returning id`)
    return zone.rows[0]?.id
  })
  expect(otherCase).toEqual(expect.any(String))

  const archived = await withTenant(tenantA, async (client) => {
    await client.query(`update app.vehicle_classes set archived_at = now() where lower(name) = 'estate'`)
    const reused = await client.query<{ id: string }>(`insert into app.vehicle_classes (name) values ('Estate') returning id`)
    return reused.rows[0]?.id
  })
  expect(archived).toEqual(expect.any(String))

  const locationOfB = await withTenant(tenantB, async (client) => {
    const location = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Hotel B', 'hotel') returning id`,
    )
    return location.rows[0]?.id
  })
  await expect(withTenant(tenantA, client =>
    client.query(
      `insert into app.price_zone_membership (zone_id, location_id)
       select id, $1 from app.price_zones where name = 'Airport'`,
      [locationOfB],
    ))).rejects.toMatchObject({ code: '23503' })

  await expect(withTenant(tenantA, async (client) => {
    const location = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Hotel Twice', 'hotel') returning id`,
    )
    await client.query(
      `insert into app.price_zone_membership (zone_id, location_id)
       select id, $1 from app.price_zones where name = 'Airport'`,
      [location.rows[0]?.id],
    )
    await client.query(
      `insert into app.price_zone_membership (zone_id, location_id)
       select id, $1 from app.price_zones where name = 'airport'`,
      [location.rows[0]?.id],
    )
  })).rejects.toMatchObject({ code: '23505' })

  await expect(withTenant(tenantA, client =>
    client.query(
      `insert into app.price_rows (from_zone_id, to_zone_id, vehicle_class_id, amount)
       select id, id, $1, '0.00' from app.price_zones where name = 'Airport'`,
      [archived],
    ))).rejects.toMatchObject({ code: '23514' })
  await expect(withTenant(tenantA, client =>
    client.query(
      `insert into app.price_rows (from_zone_id, to_zone_id, vehicle_class_id, amount, currency)
       select id, id, $1, '15.00', 'USD' from app.price_zones where name = 'Airport'`,
      [archived],
    ))).rejects.toMatchObject({ code: '23514' })

  const row = await withTenant(tenantA, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `insert into app.price_rows (from_zone_id, to_zone_id, vehicle_class_id, amount)
       select id, id, $1, '15.00' from app.price_zones where name = 'Airport'
       returning id`,
      [archived],
    )
    return inserted.rows[0]?.id
  })
  await expect(withTenant(tenantA, client =>
    client.query(
      `insert into app.price_rows (from_zone_id, to_zone_id, vehicle_class_id, amount)
       select id, id, $1, '16.00' from app.price_zones where name = 'Airport'`,
      [archived],
    ))).rejects.toMatchObject({ code: '23505' })
  await withTenant(tenantA, async (client) => {
    await client.query('update app.price_rows set archived_at = now() where id = $1', [row])
    await client.query(
      `insert into app.price_rows (from_zone_id, to_zone_id, vehicle_class_id, amount)
       select id, id, $1, '16.00' from app.price_zones where name = 'Airport'`,
      [archived],
    )
  })
})
