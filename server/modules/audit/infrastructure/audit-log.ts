import type { AuditEntryList, AuditFact } from '../../../../shared'
import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { auditEntrySchema, auditFactSchema } from '../../../../shared'
import { adminOnly, requireRole } from '../../tenancy'

/** One entry to append. The Tenant is the open session's and is never a field. */
export type AuditEntryInput = AuditFact & { readonly actorUserId: string }

const entryInputSchema = z.intersection(auditFactSchema, z.object({ actorUserId: z.string().min(1) }))

/**
 * Append one entry on the caller's transaction, so it commits or rolls back
 * with the action it records. Application code writes only through
 * `audit.append_entry` (ADR-0014). It takes the Tenant from `app.tenant_id`
 * and refuses when the transaction has none, so the caller must have opened
 * a tenant session.
 * Admin, Dispatcher, and Driver each record what they did. A role the
 * session does not mint is refused before the insert (ADR-0050). The
 * invoice job has no member and uses {@link appendAuditEntryForJob}.
 */
export async function appendAuditEntry(
  transaction: TenantTransaction,
  actor: RoleActor,
  input: AuditEntryInput,
): Promise<void> {
  requireRole(actor, ['admin', 'dispatcher', 'driver'])
  await writeAuditEntry(transaction, input)
}

/**
 * The invoice job appends requested, issued, and failed. The office check
 * ran when the invoice was requested. This loader checks no role (ADR-0050).
 */
export async function appendAuditEntryForJob(transaction: TenantTransaction, input: AuditEntryInput): Promise<void> {
  await writeAuditEntry(transaction, input)
}

async function writeAuditEntry(transaction: TenantTransaction, input: AuditEntryInput): Promise<void> {
  const entry = entryInputSchema.parse(input)
  await transaction.execute(sql`
    select audit.append_entry(${entry.action}, ${entry.actorUserId}, ${entry.subjectUserId}, ${JSON.stringify(entry.data)}::jsonb)
  `)
}

const entryRows = z.object({ rows: z.array(auditEntrySchema) })

/** The screen shows the latest entries only; there is no paging yet. */
const listLimit = 100

/**
 * This Tenant's newest entries. RLS limits the rows to the session's Tenant.
 * Names come from `app.tenant_member`, so someone who has left the Tenant
 * has a null name rather than one read from `auth.user`.
 * A `ride.assigned` row stores ids only. The Driver name and Vehicle plate
 * are joined here for the screen. A `ride.accepted` row joins the Driver
 * name and does not join the plate. A `ride.returned_to_assigned` row joins
 * the Driver name and does not join the plate. The actor is the office
 * member who corrected the Transfer.
 * A `ride.accepted_by_phone` row joins
 * neither: the screen names the office member from `tenant_member`, and a
 * member who has left has a null name. The plate stays off that row.
 * A `ride.done` row joins the Driver name and does not join the plate.
 * The actor is the person who marked it done.
 * A `ride.no_show` row joins the Driver name and does not join the plate.
 * The actor is the person who marked the No-show after the wait.
 * A `ride.no_show_early` row joins the Driver name and does not join the plate.
 * The actor is the office member who marked it before the wait.
 * A `ride.cancelled` row joins the Driver name when a Driver id is stored.
 * An unassigned cancel stores null, so the name is null. The actor is the
 * person who cancelled. The plate is not joined.
 * A `ride.declined` row joins the Driver name and the plate. The actor is
 * the Driver who declined. The ids are the ones that were cleared.
 * A `ride.landing_recorded` row joins the Driver name when a Driver id is
 * stored. An unassigned change stores null, so the name is null. The actor
 * is the person who recorded or cleared the landing time. The plate is not joined.
 * A vehicle change, a clear, and a reassignment join the Driver name and
 * the plate from the ids on the row. A clear's ids are the ones removed.
 * Drizzle hands timestamptz back as Postgres text, so the instant is
 * formatted as UTC ISO here rather than parsed in JavaScript.
 */
export async function listAuditEntries(transaction: TenantTransaction, actor: RoleActor): Promise<AuditEntryList> {
  // The audit list is Admin only. A Dispatcher, a Driver, and any other role are refused before the query (ADR-0050).
  adminOnly(actor)
  const { rows } = entryRows.parse(await transaction.execute(sql`
    select e.id,
           to_char(e.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as "occurredAt",
           e.action,
           e.actor_user_id as "actorUserId",
           actor.name as "actorName",
           e.subject_user_id as "subjectUserId",
           subject.name as "subjectName",
           e.data,
           assigned_driver.name as "driverName",
           assigned_vehicle.registration_plate as "vehiclePlate"
    from app.audit_entry as e
    left join app.tenant_member as actor on actor.user_id = e.actor_user_id
    left join app.tenant_member as subject on subject.user_id = e.subject_user_id
    left join app.drivers as assigned_driver
      on e.action in ('ride.assigned', 'ride.accepted', 'ride.returned_to_assigned', 'ride.done', 'ride.no_show', 'ride.no_show_early', 'ride.cancelled', 'ride.declined', 'ride.landing_recorded', 'ride.vehicle_changed', 'ride.cleared', 'ride.reassigned', 'ride.handed_off')
      and assigned_driver.tenant_id = e.tenant_id
      and assigned_driver.id = (e.data->>'driverId')::uuid
    left join app.vehicles as assigned_vehicle
      on e.action in ('ride.assigned', 'ride.declined', 'ride.vehicle_changed', 'ride.cleared', 'ride.reassigned', 'ride.handed_off')
      and assigned_vehicle.tenant_id = e.tenant_id
      and assigned_vehicle.id = (e.data->>'vehicleId')::uuid
    order by e.occurred_at desc, e.id desc
    limit ${listLimit}
  `))
  return { entries: rows }
}
