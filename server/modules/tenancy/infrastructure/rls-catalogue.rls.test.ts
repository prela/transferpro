import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, expect, it } from 'vitest'

/**
 * Catalogue seam: every app base table, read from pg_catalog.
 * The facts are policy presence, privilege grants, and the test map.
 * Policy SQL text is not an observation.
 */
loadEnvFile('.env')

const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl)
  throw new Error('DATABASE_URL is required (the transferpro_app role)')

const pool = new pg.Pool({ connectionString: databaseUrl })
const root = fileURLToPath(new URL('../../../../', import.meta.url))

/**
 * DELETE on the app role, each key naming the ADR that allows it.
 * Any other app table with DELETE fails this catalogue.
 */
const appRoleDelete = {
  mail_outbox: 'ADR-0045',
  unavailability_windows: 'ADR-0034',
  client_contact_persons: 'ADR-0049',
  price_zone_membership: 'ADR-0071',
  roster: 'ADR-0073',
} as const

/**
 * One entry per app base table. A table the database has and this map
 * does not is a failing catalogue, including a table added later.
 */
const crossTenantTest = {
  tenant_settings: {
    file: 'server/modules/tenancy/infrastructure/tenant-settings.rls.test.ts',
    titles: ['tenant B cannot read or write Tenant A settings'],
  },
  audit_entry: {
    file: 'server/modules/audit/infrastructure/audit-entry.rls.test.ts',
    titles: [
      'a session reads its own Tenant\'s entries only, and no session reads none',
      'the app role cannot insert, update, delete, or truncate an entry, even in its own Tenant, and the auth role cannot touch the table',
    ],
  },
  clients: {
    file: 'server/modules/clients/infrastructure/client.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A clients'],
  },
  drivers: {
    file: 'server/modules/drivers/infrastructure/driver.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A drivers'],
  },
  vehicles: {
    file: 'server/modules/vehicles/infrastructure/vehicle.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A vehicles'],
  },
  locations: {
    file: 'server/modules/locations/infrastructure/location.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A locations'],
  },
  roster: {
    file: 'server/modules/roster/infrastructure/roster.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A roster rows, and Tenant A can delete its own'],
  },
  transfers: {
    file: 'server/modules/transfers/infrastructure/transfer.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A transfers or rides, and a second Ride is refused'],
  },
  rides: {
    file: 'server/modules/transfers/infrastructure/transfer.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A transfers or rides, and a second Ride is refused'],
  },
  ride_alert: {
    file: 'server/modules/transfers/infrastructure/transfer.rls.test.ts',
    titles: ['tenant B cannot read or write Tenant A decline alerts'],
  },
  mail_outbox: {
    file: 'server/modules/mail/infrastructure/outbox.rls.test.ts',
    titles: ['hides Tenant A entries from Tenant B, and Tenant B cannot change or delete them'],
  },
  unavailability_windows: {
    file: 'server/modules/transfers/infrastructure/unavailability.rls.test.ts',
    titles: ['keeps another Tenant out of every window read and write'],
  },
  client_contact_persons: {
    file: 'server/modules/clients/infrastructure/contact-person.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A contact persons, and a live contact person cannot be deleted'],
  },
  partners: {
    file: 'server/modules/partners/infrastructure/partner.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A partners'],
  },
  client_notes: {
    file: 'server/modules/clients/infrastructure/client-note.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A notes, and the app role cannot delete one'],
  },
  client_billing_details: {
    file: 'server/modules/clients/infrastructure/client-billing.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A billing details, and the app role cannot delete them'],
  },
  invoicing_settings: {
    file: 'server/modules/invoicing/infrastructure/settings.rls.test.ts',
    titles: ['stores ciphertext only, and Tenant A cannot read or write Tenant B'],
  },
  invoices: {
    file: 'server/modules/invoicing/infrastructure/invoice.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A invoices'],
  },
  invoicing_create_gate: {
    file: 'server/modules/invoicing/infrastructure/invoice.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A invoicing create gate'],
  },
  operating_area: {
    file: 'server/modules/tenancy/infrastructure/operating-area.rls.test.ts',
    titles: ['hides another Tenant\'s area and refuses a cross-tenant write, a bad bound, a second active area, and a delete'],
  },
  vehicle_classes: {
    file: 'server/modules/price-list/infrastructure/price-list.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A classes, zones, membership, or rows'],
  },
  price_zones: {
    file: 'server/modules/price-list/infrastructure/price-list.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A classes, zones, membership, or rows'],
  },
  price_zone_membership: {
    file: 'server/modules/price-list/infrastructure/price-list.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A classes, zones, membership, or rows'],
  },
  price_rows: {
    file: 'server/modules/price-list/infrastructure/price-list.rls.test.ts',
    titles: ['tenant B cannot read or change Tenant A classes, zones, membership, or rows'],
  },
} as const

afterAll(async () => {
  await pool.end()
})

interface PolicyFact {
  relname: string
  polname: string | null
  polpermissive: boolean | null
  has_using: boolean | null
  has_check: boolean | null
}

it('every app table isolates the tenant, grants public nothing, and names its cross-tenant test', async () => {
  const client = await pool.connect()
  try {
    const policies = await client.query<PolicyFact>(
      `select c.relname,
              p.polname,
              p.polpermissive,
              (p.polqual is not null) as has_using,
              (p.polwithcheck is not null) as has_check
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_policy p on p.polrelid = c.oid
       where n.nspname = 'app' and c.relkind = 'r'
       order by c.relname, p.polname`,
    )
    const byTable = new Map<string, PolicyFact[]>()
    for (const row of policies.rows) {
      const list = byTable.get(row.relname) ?? []
      list.push(row)
      byTable.set(row.relname, list)
    }
    const tables = [...byTable.keys()].sort()
    const mapped = Object.keys(crossTenantTest).sort()
    expect(tables).toEqual(mapped)

    const gaps: string[] = []
    for (const table of tables) {
      const rows = byTable.get(table) ?? []
      const named = rows.filter(row => row.polname !== null)
      const isolation = named.filter(row => row.polname === 'tenant_isolation')
      if (isolation.length !== 1 || isolation[0]?.polpermissive !== true || isolation[0]?.has_using !== true || isolation[0]?.has_check !== true)
        gaps.push(`${table}: tenant_isolation`)
      for (const row of named) {
        if (row.polname !== 'tenant_isolation' && row.polpermissive !== false)
          gaps.push(`${table}: ${row.polname}`)
      }
    }
    expect(gaps).toEqual([])

    const publicGrants = await client.query<{ relname: string, privilege_type: string }>(
      `select c.relname, acl.privilege_type
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       cross join lateral aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r'::"char", c.relowner))) acl
       where n.nspname = 'app'
         and c.relkind = 'r'
         and acl.grantee = 0
       order by c.relname, acl.privilege_type`,
    )
    expect(publicGrants.rows).toEqual([])

    const publicColumns = await client.query<{ relname: string, attname: string }>(
      `select c.relname, a.attname
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       cross join lateral aclexplode(a.attacl) acl
       where n.nspname = 'app'
         and c.relkind = 'r'
         and acl.grantee = 0
       order by c.relname, a.attname`,
    )
    expect(publicColumns.rows).toEqual([])

    const deletes = await client.query<{ relname: string }>(
      `select c.relname
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'app'
         and c.relkind = 'r'
         and has_table_privilege('transferpro_app', c.oid, 'DELETE')
       order by c.relname`,
    )
    expect(deletes.rows.map(row => row.relname)).toEqual(Object.keys(appRoleDelete).sort())

    const missing: string[] = []
    for (const [table, entry] of Object.entries(crossTenantTest)) {
      const source = readFileSync(join(root, entry.file), 'utf8').replaceAll('\\\'', '\'')
      for (const title of entry.titles) {
        if (!source.includes(`it('${title}'`))
          missing.push(`${table}: ${entry.file}`)
      }
    }
    expect(missing).toEqual([])
  }
  finally {
    client.release()
  }
})
