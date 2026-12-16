import type { InvoiceState } from '../../../../shared'
import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import type { InvoiceStatusCandidate, InvoiceStatusEffect } from '../domain/invoice'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { invoiceStateSchema } from '../../../../shared'
import { officeOnly } from '../../tenancy'
import { INVOICE_STATUS_BUDGET, paymentReportingReminderDue } from '../domain/invoice'

const candidateRow = z.object({
  id: z.uuid(),
  state: z.enum(['created', 'cancelling', 'cancelled']),
  toolInvoiceId: z.string().min(1),
})

/**
 * Created and cancelling invoices, and a cancelled invoice whose storno
 * is not yet sent. Oldest check first. A null check is first. The limit
 * is the per-run budget. RLS keeps the rows to this Tenant.
 */
export async function loadInvoiceStatusCandidates(
  transaction: TenantTransaction,
): Promise<InvoiceStatusCandidate[]> {
  const selected = z.object({ rows: z.array(candidateRow) }).parse(await transaction.execute(sql`
    select id, state, tool_invoice_id as "toolInvoiceId"
    from app.invoices
    where tool_invoice_id is not null
      and (
        state in ('created', 'cancelling')
        or (state = 'cancelled' and storno_sent = false and storno_number is not null)
      )
    order by status_checked_at asc nulls first, id
    limit ${INVOICE_STATUS_BUDGET}
  `))
  return selected.rows
}

/** Stamp the check. A state change is written in the same update, and only from the state the read started in. */
export async function saveInvoiceStatusEffect(
  transaction: TenantTransaction,
  effect: InvoiceStatusEffect,
  checkedAt: Date,
): Promise<void> {
  const at = checkedAt.toISOString()
  if ('stornoNumber' in effect) {
    await transaction.execute(sql`
      update app.invoices
      set state = 'cancelled',
          storno_number = ${effect.stornoNumber},
          storno_link = ${effect.stornoLink},
          storno_sent = ${effect.stornoSent},
          storno_from = null,
          status_checked_at = ${at},
          updated_at = now()
      where id = ${effect.id} and state = 'cancelling'
    `)
    return
  }
  if ('stornoSent' in effect) {
    await transaction.execute(sql`
      update app.invoices
      set storno_sent = true,
          status_checked_at = ${at},
          updated_at = now()
      where id = ${effect.id} and state = 'cancelled'
    `)
    return
  }
  if (effect.state === 'sent') {
    await transaction.execute(sql`
      update app.invoices
      set state = 'sent',
          status_checked_at = ${at},
          updated_at = now()
      where id = ${effect.id} and state = 'created'
    `)
    return
  }
  await transaction.execute(sql`
    update app.invoices
    set status_checked_at = ${at},
        updated_at = now()
    where id = ${effect.id} and state = ${effect.state}
  `)
}

const warningRow = z.object({
  transferReference: z.uuid(),
  state: z.enum(['created', 'failed', 'cancelled']),
})

export interface InvoiceHomeNotice {
  readonly transferReference: string
  readonly kind: 'unsent' | 'failed'
}

/**
 * Unsent is `created`, or `cancelled` whose storno the office has not
 * sent. Failed is its own warning. A sent invoice in Croatian is what
 * the reminder looks for. The language is the country at issue time.
 */
export async function readInvoiceHomeNotices(
  transaction: TenantTransaction,
  actor: RoleActor,
  now: Date,
  timeZone: string,
): Promise<{ warnings: InvoiceHomeNotice[], paymentReportingReminder: boolean }> {
  // Home's invoice warnings are office data. A Driver, and any other role, is refused before the query (ADR-0050).
  officeOnly(actor)
  const selected = z.object({ rows: z.array(warningRow) }).parse(await transaction.execute(sql`
    select transfer_reference as "transferReference", state
    from app.invoices
    where state in ('created', 'failed')
       or (state = 'cancelled' and storno_sent = false and storno_number is not null)
  `))
  const sent = z.object({
    rows: z.array(z.object({ present: z.boolean() })),
  }).parse(await transaction.execute(sql`
    select exists (
      select 1 from app.invoices
      where state = 'sent' and language = 'hr'
    ) as present
  `))
  return {
    warnings: selected.rows.map(row => ({
      transferReference: row.transferReference,
      kind: row.state === 'failed' ? 'failed' as const : 'unsent' as const,
    })),
    paymentReportingReminder: paymentReportingReminderDue(now, timeZone, sent.rows[0]?.present === true),
  }
}

const stateRow = z.object({
  transferReference: z.uuid(),
  state: invoiceStateSchema,
})

/**
 * The newest invoice for each Transfer, including a cancelled one.
 * A miss means the Transfer has no invoice. Partner history does not call this.
 */
export async function readLatestInvoiceStates(
  transaction: TenantTransaction,
  actor: RoleActor,
  transferIds: readonly string[],
): Promise<Map<string, InvoiceState>> {
  // A Client's invoice states are office data. A Driver, and any other role, is refused before the query (ADR-0050).
  officeOnly(actor)
  const found = new Map<string, InvoiceState>()
  if (transferIds.length === 0)
    return found
  const ids = sql.join(transferIds.map(id => sql`${id}`), sql`, `)
  const selected = z.object({ rows: z.array(stateRow) }).parse(await transaction.execute(sql`
    select distinct on (transfer_reference)
      transfer_reference as "transferReference",
      state
    from app.invoices
    where transfer_reference in (${ids})
    order by transfer_reference, created_at desc
  `))
  for (const row of selected.rows)
    found.set(row.transferReference, row.state)
  return found
}
