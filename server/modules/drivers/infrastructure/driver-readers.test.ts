import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as drivers from '..'
import { driverAssignState, driverIsInTenant, driverPresence, loadActiveDriverIds, loadDriverDocumentExpiry, loadDriverIdForPhone, loadDriverLicencesForPhone, loadDriverLinkedToMember, loadDrivers, unlinkDepartingDriver } from '..'
import { TenantAccessError } from '../../tenancy'

const driverId = 'a1a1a1a1-1111-4111-8111-111111111111'
const memberUserId = 'b2b2b2b2-2222-4222-8222-222222222222'
const actorUserId = 'c3c3c3c3-3333-4333-8333-333333333333'

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * `driver` is outside the office allow-list. `dispatcher` is outside the
 * admin allow-list. `admin` is outside the Driver allow-list. `billing` is
 * not a Tenant role. A worker loader is not here: it checks no role.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'driverAssignState',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => driverAssignState(transaction, actor, driverId),
  },
  {
    name: 'driverIsInTenant',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => driverIsInTenant(transaction, actor, driverId),
  },
  {
    name: 'driverPresence',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => driverPresence(transaction, actor, driverId),
  },
  {
    name: 'loadActiveDriverIds',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadActiveDriverIds(transaction, actor),
  },
  {
    name: 'loadDriverDocumentExpiry',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadDriverDocumentExpiry(transaction, actor, [driverId]),
  },
  {
    name: 'loadDriverIdForPhone',
    refused: ['admin', 'billing'],
    call: (transaction, actor) => loadDriverIdForPhone(transaction, actor, memberUserId),
  },
  {
    name: 'loadDriverLicencesForPhone',
    refused: ['admin', 'billing'],
    call: (transaction, actor) => loadDriverLicencesForPhone(transaction, actor, memberUserId),
  },
  {
    name: 'loadDriverLinkedToMember',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadDriverLinkedToMember(transaction, actor, memberUserId),
  },
  {
    name: 'loadDrivers',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadDrivers(transaction, actor, false),
  },
  {
    name: 'unlinkDepartingDriver',
    refused: ['dispatcher', 'billing'],
    call: (transaction, actor) => unlinkDepartingDriver(transaction, actor, actorUserId, memberUserId, false, async () => 0),
  },
]

/**
 * Everything else on the public entry. HTTP handlers take the session
 * actor. A new export fails this test until it is classified, and a
 * transaction reader joins `readers`.
 */
const notTransactionReaders = [
  'archiveDriver',
  'createDriver',
  'DriverArchivedError',
  'DriverNotFoundError',
  'listDrivers',
  'unarchiveDriver',
  'updateDriver',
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

it('the refusal table names every exported Driver reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(drivers).sort())
})
