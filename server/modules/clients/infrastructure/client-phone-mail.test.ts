import type { SQL } from 'drizzle-orm'
import type { TenantTransaction } from '../../../core/index'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import { TenantAccessError } from '../../tenancy'
import { ClientNotFoundError, loadClientForDriver, loadClientNameForWorkOrder } from './clients'

const clientId = 'a1a1a1a1-1111-4111-8111-111111111111'
const dialect = new PgDialect()

/**
 * Admin, Dispatcher, and a role the session does not know are outside the
 * Driver allow-list. The expected roles are literals, not the list the
 * reader reads.
 */
const refusedRoles = ['admin', 'dispatcher', 'billing'] as const

function quietTransaction(): { transaction: TenantTransaction, queries: () => number } {
  let queries = 0
  const transaction = {
    execute() {
      queries += 1
      throw new Error('queried')
    },
  } as unknown as TenantTransaction
  return { transaction, queries: () => queries }
}

it.each(refusedRoles)('refuses a %s before it reads a Client for the phone', async (role) => {
  const db = quietTransaction()
  const error = await loadClientForDriver(db.transaction, { role }, clientId)
    .then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})

it('returns the name and the kind for a driver, and the name alone for the mail', async () => {
  const seen: string[] = []
  const transaction = {
    async execute(query: SQL) {
      const text = dialect.sqlToQuery(query).sql
      seen.push(text)
      if (text.includes('kind'))
        return { rows: [{ name: 'N', kind: 'agency' }] }
      return { rows: [{ name: 'N' }] }
    },
  } as unknown as TenantTransaction

  await expect(loadClientForDriver(transaction, { role: 'driver' }, clientId)).resolves.toEqual({
    name: 'N',
    kind: 'agency',
  })
  await expect(loadClientNameForWorkOrder(transaction, clientId)).resolves.toEqual({ name: 'N' })
  expect(seen[0]).toContain('name')
  expect(seen[0]).toContain('kind')
  expect(seen[1]).toContain('name')
  expect(seen[1]).not.toContain('kind')
})

it('treats a missing Client the same on the phone and in the mail', async () => {
  const transaction = {
    async execute() {
      return { rows: [] }
    },
  } as unknown as TenantTransaction
  await expect(loadClientForDriver(transaction, { role: 'driver' }, clientId)).rejects.toBeInstanceOf(ClientNotFoundError)
  await expect(loadClientNameForWorkOrder(transaction, clientId)).rejects.toBeInstanceOf(ClientNotFoundError)
})
