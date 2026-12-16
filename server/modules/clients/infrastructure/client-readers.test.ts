import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as clients from '..'
import { loadClient, loadClientBillingDetails, loadClientForDriver, loadClientOfficeBriefs, loadClients } from '..'
import { TenantAccessError } from '../../tenancy'

const clientId = 'a1a1a1a1-1111-4111-8111-111111111111'

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * `driver` is outside the office allow-list. `admin` is outside the Driver
 * allow-list. `billing` is not a Tenant role. A worker loader is not here:
 * it checks no role.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'loadClients',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadClients(transaction, actor),
  },
  {
    name: 'loadClient',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadClient(transaction, actor, clientId),
  },
  {
    name: 'loadClientForDriver',
    refused: ['admin', 'billing'],
    call: (transaction, actor) => loadClientForDriver(transaction, actor, clientId),
  },
  {
    name: 'loadClientOfficeBriefs',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadClientOfficeBriefs(transaction, actor),
  },
  {
    name: 'loadClientBillingDetails',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadClientBillingDetails(transaction, actor, clientId),
  },
]

/**
 * Everything else on the public entry. HTTP handlers take the session
 * actor. Worker loaders are on the ADR-0050 list. A new export fails this
 * test until it is classified, and a transaction reader joins `readers`.
 */
const notTransactionReaders = [
  'ClientNotFoundError',
  'ContactPersonNotFoundError',
  'createClient',
  'createContactPerson',
  'listClients',
  'listContactPersons',
  'loadClientBillingForInvoice',
  'loadClientNameForWorkOrder',
  'readClientBilling',
  'readClientNote',
  'removeClientContactPerson',
  'startContactPersonRetention',
  'updateClient',
  'updateContactPerson',
  'writeClientBilling',
  'writeClientNote',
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

it('the refusal table names every exported Client reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(clients).sort())
})
