import type { SQL } from 'drizzle-orm'
import type { TenantTransaction } from '../../../core/index'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import { TenantAccessError } from '../../tenancy'
import { loadDriverIdForPhone, loadDriverLicencesForPhone } from './drivers'

const memberUserId = '6b1e0c3a-2222-4222-8222-222222222222'
const driverId = '9e4b3f6d-5555-4555-8555-555555555555'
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

it.each(refusedRoles)('refuses a %s before it reads a Driver id for the phone', async (role) => {
  const db = quietTransaction()
  const error = await loadDriverIdForPhone(db.transaction, { role }, memberUserId)
    .then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})

it.each(refusedRoles)('refuses a %s before it reads licence dates for the phone', async (role) => {
  const db = quietTransaction()
  const error = await loadDriverLicencesForPhone(db.transaction, { role }, memberUserId)
    .then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})

it('returns the id, and the licence row, without the phone or the email', async () => {
  const seen: string[] = []
  const transaction = {
    async execute(query: SQL) {
      const text = dialect.sqlToQuery(query).sql
      seen.push(text)
      if (text.includes('driving_licence')) {
        return {
          rows: [{
            id: driverId,
            name: 'N',
            drivingLicenceExpiresOn: '2027-06-01',
            transportLicenceExpiresOn: '2028-01-31',
            memberUserId,
            archivedAt: null,
          }],
        }
      }
      return { rows: [{ id: driverId }] }
    },
  } as unknown as TenantTransaction

  await expect(loadDriverIdForPhone(transaction, { role: 'driver' }, memberUserId)).resolves.toEqual([
    { id: driverId },
  ])
  await expect(loadDriverLicencesForPhone(transaction, { role: 'driver' }, memberUserId)).resolves.toEqual([{
    id: driverId,
    name: 'N',
    memberUserId,
    drivingLicenceExpiresOn: '2027-06-01',
    transportLicenceExpiresOn: '2028-01-31',
    archivedAt: null,
  }])
  for (const text of seen) {
    expect(text).not.toContain('phone')
    expect(text).not.toContain('email')
  }
})
