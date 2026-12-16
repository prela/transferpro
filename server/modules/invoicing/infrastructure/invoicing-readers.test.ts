import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as invoicing from '..'
import {
  beginInvoiceStorno,
  finishInvoiceWithdraw,
  insertRequestedInvoice,
  lockOpenInvoice,
  readFailedInvoiceForWithdraw,
  readInvoiceHomeNotices,
  readInvoicingReadiness,
  readLatestInvoiceStates,
  readOpenInvoice,
  readOpenInvoicesForTransfers,
  replaceFailedInvoice,
} from '..'
import { TenantAccessError } from '../../tenancy'

const id = 'a1a1a1a1-1111-4111-8111-111111111111'
const now = new Date('2026-06-01T10:00:00.000Z')

const requested = {
  id,
  transferReference: id,
  clientId: id,
  lineText: 'line',
  language: 'en' as const,
  dueDays: 14,
  vatRate: 25,
  grossAmount: '10.00',
  askedBy: id,
}

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * Issuing and the invoice list are office data, so `driver` is outside
 * that allow-list. Storno and withdraw are Admin only, so `dispatcher`
 * is outside that allow-list. `billing` is not a Tenant role.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'beginInvoiceStorno',
    refused: ['dispatcher', 'billing'],
    call: (transaction, actor) => beginInvoiceStorno(transaction, actor, id, id),
  },
  {
    name: 'finishInvoiceWithdraw',
    refused: ['dispatcher', 'billing'],
    call: (transaction, actor) => finishInvoiceWithdraw(transaction, actor, id, id, id, null),
  },
  {
    name: 'insertRequestedInvoice',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => insertRequestedInvoice(transaction, actor, requested),
  },
  {
    name: 'lockOpenInvoice',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => lockOpenInvoice(transaction, actor, id),
  },
  {
    name: 'readFailedInvoiceForWithdraw',
    refused: ['dispatcher', 'billing'],
    call: (transaction, actor) => readFailedInvoiceForWithdraw(transaction, actor, id),
  },
  {
    name: 'readInvoiceHomeNotices',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readInvoiceHomeNotices(transaction, actor, now, 'UTC'),
  },
  {
    name: 'readInvoicingReadiness',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readInvoicingReadiness(transaction, actor),
  },
  {
    name: 'readLatestInvoiceStates',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readLatestInvoiceStates(transaction, actor, []),
  },
  {
    name: 'readOpenInvoice',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readOpenInvoice(transaction, actor, id),
  },
  {
    name: 'readOpenInvoicesForTransfers',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readOpenInvoicesForTransfers(transaction, actor, []),
  },
  {
    name: 'replaceFailedInvoice',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => replaceFailedInvoice(transaction, actor, requested),
  },
]

/**
 * Everything else on the public entry. Settings screens take headers.
 * The workers and the queues have no actor. A new export fails this
 * test until it is classified, and a transaction reader joins `readers`.
 */
const notTransactionReaders = [
  'INVOICE_CREATE_LEASE_MS',
  'INVOICE_CREATE_QUEUE',
  'INVOICE_STORNO_QUEUE',
  'InvoiceAdminOnlyError',
  'InvoiceNotCancellableError',
  'InvoiceNotWithdrawableError',
  'InvoicingKeyMissingError',
  'handleInvoiceCreateJob',
  'handleInvoiceStornoJob',
  'invoiceLanguage',
  'invoiceLineText',
  'invoicingMode',
  'invoicingPort',
  'invoicingPortForTenant',
  'readInvoicingSettings',
  'selectInvoicingMode',
  'startInvoiceCreateWorker',
  'startInvoiceStatusWorker',
  'startInvoiceStornoWorker',
  'withdrawFailedInvoice',
  'writeInvoicingSettings',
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

it('the refusal table names every exported invoicing reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(invoicing).sort())
})
