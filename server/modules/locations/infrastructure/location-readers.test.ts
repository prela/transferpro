import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as locations from '..'
import { loadLocation, loadLocationForDriver, loadLocations } from '..'
import { TenantAccessError } from '../../tenancy'

const locationId = 'a2a2a2a2-2222-4222-8222-222222222222'

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * `driver` is outside the office allow-list. `admin` is outside the Driver
 * allow-list. `billing` is not a Tenant role. The work-order loader checks
 * no role and is not here.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'loadLocations',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadLocations(transaction, actor, false),
  },
  {
    name: 'loadLocation',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadLocation(transaction, actor, locationId),
  },
  {
    name: 'loadLocationForDriver',
    refused: ['admin', 'billing'],
    call: (transaction, actor) => loadLocationForDriver(transaction, actor, locationId),
  },
]

/**
 * Everything else on the public entry. HTTP handlers take the session
 * actor. The work-order loader is on the ADR-0050 list. A new export fails
 * this test until it is classified, and a transaction reader joins `readers`.
 */
const notTransactionReaders = [
  'LocationArchivedError',
  'LocationIataTakenError',
  'LocationNotFoundError',
  // The embed origin is a constant the CSP names. It does not read a row.
  'MAPS_EMBED_FRAME_ORIGIN',
  'TEST_SUGGESTIONS_UNAVAILABLE_COOKIE',
  'archiveLocation',
  'createLocation',
  'listLocations',
  'loadLocationForWorkOrder',
  'mapsForApp',
  'setTestMapsEmbedOff',
  'startPlaceRefreshWorker',
  'suggestAddresses',
  'updateLocation',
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

it('the refusal table names every exported Location reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(locations).sort())
})
