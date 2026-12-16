import type { SQL } from 'drizzle-orm'
import type { TenantTransaction } from '../../../core/index'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import { TenantAccessError } from '../../tenancy'
import { loadLocationForDriver, loadLocationForWorkOrder, LocationNotFoundError } from './locations'

const locationId = 'a2a2a2a2-2222-4222-8222-222222222222'
const dialect = new PgDialect()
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

it.each(refusedRoles)('refuses a %s before it reads a Location for the phone', async (role) => {
  const db = quietTransaction()
  const error = await loadLocationForDriver(db.transaction, { role }, locationId)
    .then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})

it('returns the phone line and the mail name, and leaves the address off the mail', async () => {
  const seen: string[] = []
  const transaction = {
    async execute(query: SQL) {
      const text = dialect.sqlToQuery(query).sql
      seen.push(text)
      if (text.includes('address')) {
        return {
          rows: [{
            name: 'N',
            iata: null,
            address: '1 Road',
            placeProvider: null,
            placeRef: null,
          }],
        }
      }
      return { rows: [{ name: 'N', iata: null }] }
    },
  } as unknown as TenantTransaction

  await expect(loadLocationForDriver(transaction, { role: 'driver' }, locationId)).resolves.toEqual({
    name: 'N',
    iata: null,
    address: '1 Road',
    place: null,
  })
  await expect(loadLocationForWorkOrder(transaction, locationId)).resolves.toEqual({
    name: 'N',
    iata: null,
  })
  expect(seen[1]).not.toContain('address')
  expect(seen[1]).not.toContain('place_ref')
})

it('treats a missing Location the same on the phone and in the mail', async () => {
  const transaction = {
    async execute() {
      return { rows: [] }
    },
  } as unknown as TenantTransaction
  await expect(loadLocationForDriver(transaction, { role: 'driver' }, locationId)).rejects.toBeInstanceOf(LocationNotFoundError)
  await expect(loadLocationForWorkOrder(transaction, locationId)).rejects.toBeInstanceOf(LocationNotFoundError)
})

it('refuses a broken place pair with a fixed message', async () => {
  const transaction = {
    async execute() {
      return {
        rows: [{
          name: 'N',
          iata: null,
          address: null,
          placeProvider: 'other',
          placeRef: 'ref',
        }],
      }
    },
  } as unknown as TenantTransaction
  const error = await loadLocationForDriver(transaction, { role: 'driver' }, locationId)
    .then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(Error)
  expect((error as Error).message).toBe('Location read failed')
})
