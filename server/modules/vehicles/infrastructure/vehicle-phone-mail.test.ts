import type { SQL } from 'drizzle-orm'
import type { TenantTransaction } from '../../../core/index'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import { TenantAccessError } from '../../tenancy'
import { loadVehicleForWorkOrder, loadVehiclePlateForDriver, VehicleNotFoundError } from './vehicles'

const vehicleId = 'c1c1c1c1-1111-4111-8111-111111111111'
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

it.each(refusedRoles)('refuses a %s before it reads a plate for the phone', async (role) => {
  const db = quietTransaction()
  const error = await loadVehiclePlateForDriver(db.transaction, { role }, vehicleId)
    .then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})

it('returns the plate for the phone and the description with it for the mail', async () => {
  const seen: string[] = []
  const transaction = {
    async execute(query: SQL) {
      const text = dialect.sqlToQuery(query).sql
      seen.push(text)
      if (text.includes('description'))
        return { rows: [{ description: 'Van', registrationPlate: 'AA1' }] }
      return { rows: [{ registrationPlate: 'AA1' }] }
    },
  } as unknown as TenantTransaction

  await expect(loadVehiclePlateForDriver(transaction, { role: 'driver' }, vehicleId)).resolves.toEqual({
    registrationPlate: 'AA1',
  })
  await expect(loadVehicleForWorkOrder(transaction, vehicleId)).resolves.toEqual({
    description: 'Van',
    registrationPlate: 'AA1',
  })
  expect(seen[0]).not.toContain('description')
  expect(seen[0]).not.toContain('insurance')
  expect(seen[1]).toContain('description')
  expect(seen[1]).not.toContain('insurance')
})

it('treats a missing Vehicle the same on the phone and in the mail', async () => {
  const transaction = {
    async execute() {
      return { rows: [] }
    },
  } as unknown as TenantTransaction
  await expect(loadVehiclePlateForDriver(transaction, { role: 'driver' }, vehicleId)).rejects.toBeInstanceOf(VehicleNotFoundError)
  await expect(loadVehicleForWorkOrder(transaction, vehicleId)).rejects.toBeInstanceOf(VehicleNotFoundError)
})
