import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as partners from '..'
import { loadActivePartnerIds, loadPartner, loadPartnerOfficeContacts, loadPartners, partnerIsActive, partnerPresence, partnerPresenceForHandoff } from '..'
import { TenantAccessError } from '../../tenancy'

const partnerId = 'a1a1a1a1-1111-4111-8111-111111111111'

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * `driver` is outside the office allow-list. `billing` is not a Tenant role.
 * A Partner has no Driver reader and no worker loader.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'loadActivePartnerIds',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadActivePartnerIds(transaction, actor),
  },
  {
    name: 'loadPartner',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadPartner(transaction, actor, partnerId),
  },
  {
    name: 'loadPartnerOfficeContacts',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadPartnerOfficeContacts(transaction, actor),
  },
  {
    name: 'loadPartners',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadPartners(transaction, actor, false),
  },
  {
    name: 'partnerIsActive',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => partnerIsActive(transaction, actor, partnerId),
  },
  {
    name: 'partnerPresence',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => partnerPresence(transaction, actor, partnerId),
  },
  {
    name: 'partnerPresenceForHandoff',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => partnerPresenceForHandoff(transaction, actor, partnerId),
  },
]

/**
 * Everything else on the public entry. HTTP handlers take the session
 * actor. A new export fails this test until it is classified, and a
 * transaction reader joins `readers`.
 */
const notTransactionReaders = [
  'archivePartner',
  'createPartner',
  'listPartners',
  'PartnerArchivedError',
  'PartnerNotFoundError',
  'restorePartner',
  'updatePartner',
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

it('the refusal table names every exported Partner reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(partners).sort())
})
