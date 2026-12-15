import { loadEnvFile } from 'node:process'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'

/**
 * Invoice rows and the create gate (ADR-0051). A Tenant A session as the
 * app role cannot see Tenant B, cannot insert Tenant B's id, and an update
 * of Tenant B changes nothing. The owner seeds the Client the invoice
 * names, because that row is only the foreign key.
 */
loadEnvFile('.env')
loadEnvFile('.env.migrate')

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl)
  throw new Error('DATABASE_URL is required (the transferpro_app role)')
const migrateUrl = process.env.DATABASE_MIGRATE_URL
if (!migrateUrl)
  throw new Error('DATABASE_MIGRATE_URL is required (the transferpro_owner role)')

const pool = new pg.Pool({ connectionString: databaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateUrl })

const tenantGateA = 'a699a699-0699-4699-8699-000000000001'
const tenantGateB = 'b699b699-0699-4699-8699-000000000002'
const tenantInvoiceA = 'a699a699-0699-4699-8699-000000000003'
const tenantInvoiceB = 'b699b699-0699-4699-8699-000000000004'
const clientId = 'c699c699-0699-4699-8699-000000000004'
const transferReference = 'd699d699-0699-4699-8699-000000000004'

beforeAll(async () => {
  await ownerPool.query(
    'delete from app.invoices where tenant_id in ($1, $2, $3, $4)',
    [tenantGateA, tenantGateB, tenantInvoiceA, tenantInvoiceB],
  )
  await ownerPool.query(
    'delete from app.invoicing_create_gate where tenant_id in ($1, $2, $3, $4)',
    [tenantGateA, tenantGateB, tenantInvoiceA, tenantInvoiceB],
  )
  await ownerPool.query(
    'delete from app.clients where tenant_id in ($1, $2)',
    [tenantInvoiceA, tenantInvoiceB],
  )
})

afterAll(async () => {
  await pool.end()
  await ownerPool.end()
})

async function withTenant<T>(tenantId: string, run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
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

it('tenant B cannot read or change Tenant A invoicing create gate', async () => {
  await withTenant(tenantGateB, client => client.query(
    'insert into app.invoicing_create_gate (in_flight) values (false)',
  ))

  const seenByA = await withTenant(tenantGateA, async (client) => {
    const selected = await client.query('select in_flight from app.invoicing_create_gate')
    const updated = await client.query('update app.invoicing_create_gate set in_flight = true')
    return { rows: selected.rows, updated: updated.rowCount }
  })
  expect(seenByA.rows).toEqual([])
  expect(seenByA.updated).toBe(0)

  await expect(withTenant(tenantGateA, client => client.query(
    'insert into app.invoicing_create_gate (tenant_id, in_flight) values ($1, true)',
    [tenantGateB],
  ))).rejects.toMatchObject({ code: '42501' })

  const stored = await ownerPool.query<{ in_flight: boolean }>(
    'select in_flight from app.invoicing_create_gate where tenant_id = $1',
    [tenantGateB],
  )
  expect(stored.rows).toEqual([{ in_flight: false }])
})

it('tenant B cannot read or change Tenant A invoices', async () => {
  await ownerPool.query(
    `insert into app.clients (id, tenant_id, name, kind) values ($1, $2, 'Buyer', 'agency')`,
    [clientId, tenantInvoiceB],
  )
  const inserted = await withTenant(tenantInvoiceB, client => client.query<{ id: string }>(
    `insert into app.invoices (
       transfer_reference, state, client_id, line_text, language,
       due_days, vat_rate, gross_amount, asked_by
     )
     values ($1, 'requested', $2, 'Transfer', 'hr', 15, 25, 1, 'office')
     returning id`,
    [transferReference, clientId],
  ))
  const invoiceId = inserted.rows[0]?.id
  if (!invoiceId)
    throw new Error('invoice insert returned no id')

  const seenByA = await withTenant(tenantInvoiceA, async (client) => {
    const selected = await client.query('select id from app.invoices')
    const updated = await client.query(
      `update app.invoices set state = 'failed' where id = $1`,
      [invoiceId],
    )
    return { rows: selected.rows, updated: updated.rowCount }
  })
  expect(seenByA.rows).toEqual([])
  expect(seenByA.updated).toBe(0)

  await expect(withTenant(tenantInvoiceA, client => client.query(
    `insert into app.invoices (
       tenant_id, transfer_reference, state, client_id, line_text, language,
       due_days, vat_rate, gross_amount, asked_by
     )
     values ($1, $2, 'requested', $3, 'Transfer', 'hr', 15, 25, 1, 'office')`,
    [tenantInvoiceB, transferReference, clientId],
  ))).rejects.toMatchObject({ code: '42501' })

  const stored = await ownerPool.query<{ state: string }>(
    'select state from app.invoices where id = $1',
    [invoiceId],
  )
  expect(stored.rows).toEqual([{ state: 'requested' }])
})
