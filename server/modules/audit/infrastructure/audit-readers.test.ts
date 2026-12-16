import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as audit from '..'
import { appendAuditEntry, listAuditEntries } from '..'
import { TenantAccessError } from '../../tenancy'

const id = 'a1a1a1a1-1111-4111-8111-111111111111'

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * Admin, Dispatcher, and Driver each append what they did, so no Tenant
 * role is outside that allow-list: `billing` and `owner` are both roles
 * the session does not mint. The list is Admin only, so `dispatcher` is
 * outside it. The invoice job's loader checks no role and is not here.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'appendAuditEntry',
    refused: ['billing', 'owner'],
    call: (transaction, actor) => appendAuditEntry(transaction, actor, {
      action: 'member.removed',
      actorUserId: id,
      subjectUserId: id,
      data: { role: 'driver' },
    }),
  },
  {
    name: 'listAuditEntries',
    refused: ['dispatcher', 'billing'],
    call: (transaction, actor) => listAuditEntries(transaction, actor),
  },
]

/**
 * The invoice job has no member. A new export fails this test until it
 * is classified, and a transaction reader joins `readers`.
 */
const notTransactionReaders = [
  'appendAuditEntryForJob',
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

it('the refusal table names every exported audit reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(audit).sort())
})
