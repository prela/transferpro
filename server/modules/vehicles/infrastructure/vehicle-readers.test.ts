import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as vehicles from '..'
import { loadActiveVehicleIds, loadVehicle, loadVehicleDocumentExpiry, loadVehiclePlateForDriver, loadVehicles, vehiclePresence, vehiclePresenceForAssign } from '..'
import { TenantAccessError } from '../../tenancy'

const vehicleId = 'a1a1a1a1-1111-4111-8111-111111111111'

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * `driver` is outside the office allow-list. `admin` is outside the Driver
 * allow-list. `billing` is not a Tenant role. `loadVehicleForWorkOrder` is
 * a worker loader: it checks no role.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'loadActiveVehicleIds',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadActiveVehicleIds(transaction, actor),
  },
  {
    name: 'loadVehicle',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadVehicle(transaction, actor, vehicleId),
  },
  {
    name: 'loadVehicleDocumentExpiry',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadVehicleDocumentExpiry(transaction, actor, [vehicleId]),
  },
  {
    name: 'loadVehiclePlateForDriver',
    refused: ['admin', 'billing'],
    call: (transaction, actor) => loadVehiclePlateForDriver(transaction, actor, vehicleId),
  },
  {
    name: 'loadVehicles',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadVehicles(transaction, actor, false),
  },
  {
    name: 'vehiclePresence',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => vehiclePresence(transaction, actor, vehicleId),
  },
  {
    name: 'vehiclePresenceForAssign',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => vehiclePresenceForAssign(transaction, actor, vehicleId),
  },
]

/**
 * Everything else on the public entry. HTTP handlers take the session
 * actor. A worker loader is on the ADR-0050 list. A new export fails this
 * test until it is classified, and a transaction reader joins `readers`.
 */
const notTransactionReaders = [
  'archiveVehicle',
  'createVehicle',
  'listVehicles',
  'loadVehicleForWorkOrder',
  'updateVehicle',
  'VehicleArchivedError',
  'VehicleArchivedPlateError',
  'VehicleNotFoundError',
  'VehiclePlateTakenError',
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

it('the refusal table names every exported Vehicle reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(vehicles).sort())
})
