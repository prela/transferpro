import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import { lockDepartingRides, recordLandingTime } from '..'
import { loadVehicleClass, PriceListForbiddenError } from '../../price-list'
import { TenantAccessError } from '../../tenancy'

const id = 'a1a1a1a1-1111-4111-8111-111111111111'
const now = new Date('2026-06-01T10:00:00.000Z')

/**
 * Readers the error-level rule still named after T5's three modules
 * (ADR-0050). Landing is every Tenant role, so `billing` and `owner` are
 * both outside it. Releasing a departing Driver is Admin only. A vehicle
 * class on a booking is office data.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'recordLandingTime',
    refused: ['billing', 'owner'],
    call: (transaction, actor) => recordLandingTime(transaction, actor, id, null, now),
  },
  {
    name: 'lockDepartingRides',
    refused: ['dispatcher', 'billing'],
    call: (transaction, actor) => lockDepartingRides(transaction, actor, id),
  },
  {
    name: 'loadVehicleClass',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadVehicleClass(transaction, actor, id),
  },
]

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

const cases = readers.flatMap(reader =>
  reader.refused.map(role => ({ name: reader.name, role, call: reader.call })),
)

it.each(cases)('$name refuses $role before any query', async ({ name, call, role }) => {
  const db = quietTransaction()
  const error = await call(db.transaction, { role }).then(() => undefined, (caught: unknown) => caught)
  // The price list keeps its own 403. The shared guard still runs first (ADR-0071).
  expect(error).toBeInstanceOf(name === 'loadVehicleClass' ? PriceListForbiddenError : TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})
