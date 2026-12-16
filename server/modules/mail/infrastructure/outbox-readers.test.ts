import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import {
  enqueueOutboxJobForOffice,
  markWorkOrderStale,
  noteWorkOrderAttempt,
  readOutboxKind,
  recordInvitation,
  recordWorkOrder,
  settleFailedOutboxEntry,
} from '..'
import { TenantAccessError } from '../../tenancy'

const id = 'a1a1a1a1-1111-4111-8111-111111111111'
const when = new Date('2026-06-01T10:00:00.000Z')

/**
 * Office outbox writes the error-level rule still named (ADR-0050).
 * A work order is office data, so `driver` is outside that allow-list.
 * An invitation is Admin only, so `dispatcher` is outside it. The job's
 * own loaders check no role and are not here.
 */
const quietQueue = {
  async enqueue() {
    throw new Error('queued')
  },
}

const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'enqueueOutboxJobForOffice',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => enqueueOutboxJobForOffice(quietQueue as never, actor, { tenantId: id }, transaction, id, when, 'work_order'),
  },
  {
    name: 'enqueueOutboxJobForOffice invitation',
    refused: ['dispatcher', 'billing'],
    call: (transaction, actor) => enqueueOutboxJobForOffice(quietQueue as never, actor, { tenantId: id }, transaction, id, when, 'invitation'),
  },
  {
    name: 'markWorkOrderStale',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => markWorkOrderStale(transaction, actor, id),
  },
  {
    name: 'noteWorkOrderAttempt',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => noteWorkOrderAttempt(transaction, actor, id, 'sent'),
  },
  {
    name: 'readOutboxKind',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readOutboxKind(transaction, actor, id),
  },
  {
    name: 'recordInvitation',
    refused: ['dispatcher', 'billing'],
    call: (transaction, actor) => recordInvitation(transaction, actor, id, when),
  },
  {
    name: 'recordWorkOrder',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => recordWorkOrder(transaction, actor, {
      rideId: id,
      driverId: id,
      vehicleId: null,
      status: 'assigned',
      email: '',
    }),
  },
  {
    name: 'settleFailedOutboxEntry',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => settleFailedOutboxEntry(transaction, actor, 'work_order', id, 'sent'),
  },
  {
    name: 'settleFailedOutboxEntry invitation',
    refused: ['dispatcher', 'billing'],
    call: (transaction, actor) => settleFailedOutboxEntry(transaction, actor, 'invitation', id, 'sent'),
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

it.each(cases)('$name refuses $role before any query', async ({ call, role }) => {
  const db = quietTransaction()
  const error = await call(db.transaction, { role }).then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})
