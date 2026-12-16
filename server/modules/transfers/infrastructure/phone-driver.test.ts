import type { TenantTransaction } from '../../../core/index'
import { expect, it } from 'vitest'
import { TenantAccessError } from '../../tenancy'
import { linkedPhoneDriver } from './phone-driver'

const memberUserId = '6b1e0c3a-2222-4222-8222-222222222222'
const driverId = '9e4b3f6d-5555-4555-8555-555555555555'

function transaction(rows: { id: string }[]): TenantTransaction {
  return {
    async execute() {
      return { rows }
    },
  } as unknown as TenantTransaction
}

it('returns the one linked Driver and treats none or two as a miss', async () => {
  const actor = { role: 'driver', userId: memberUserId }
  await expect(linkedPhoneDriver(transaction([{ id: driverId }]), actor, 'Ride accept failed')).resolves.toEqual({ id: driverId })
  await expect(linkedPhoneDriver(transaction([]), actor, 'Ride accept failed')).resolves.toBeUndefined()
  await expect(linkedPhoneDriver(transaction([{ id: driverId }, { id: driverId }]), actor, 'Ride accept failed')).resolves.toBeUndefined()
})

it('keeps a role refusal as 403', async () => {
  let queries = 0
  const db = {
    async execute() {
      queries += 1
      return { rows: [] }
    },
  } as unknown as TenantTransaction
  const error = await linkedPhoneDriver(db, { role: 'admin', userId: memberUserId }, 'Ride accept failed')
    .then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(queries).toBe(0)
})
