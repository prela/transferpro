import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as roster from '..'
import { rosteredDriversOnDates, vehicleIdForDriverOnDate } from '..'
import { TenantAccessError } from '../../tenancy'

const driverId = 'a1a1a1a1-1111-4111-8111-111111111111'
const rosterDate = '2026-06-01'

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * Both readers are office data. `driver` is outside that allow-list.
 * `billing` is not a Tenant role. The HTTP commands open the session
 * themselves and are not in this table.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'rosteredDriversOnDates',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => rosteredDriversOnDates(transaction, actor, [rosterDate]),
  },
  {
    name: 'vehicleIdForDriverOnDate',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => vehicleIdForDriverOnDate(transaction, actor, driverId, rosterDate),
  },
]

/**
 * Everything else on the public entry. HTTP handlers take the session
 * actor. A new export fails this test until it is classified, and a
 * transaction reader joins `readers`.
 */
const notTransactionReaders = [
  'RosterDriverArchivedError',
  'RosterDriverTakenError',
  'RosterNotFoundError',
  'RosterVehicleArchivedError',
  'RosterVehicleTakenError',
  'listRosterDay',
  'setRosterDay',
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

it.each(cases)('$name refuses $role before any query', async ({ call, role }) => {
  const db = quietTransaction()
  const error = await call(db.transaction, { role }).then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})

it('the refusal table names every exported roster reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(roster).sort())
})
