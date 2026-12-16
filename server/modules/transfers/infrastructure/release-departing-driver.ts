import type { TenantContext, TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import type { StagedWorkOrder } from './work-order'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { changeMemberRoleBodySchema } from '../../../../shared'
import { getLogger, hideDatabaseError, loadAppEnv } from '../../../core/index'
import { unlinkDepartingDriver } from '../../drivers'
import { adminOnly, mailerForApp, MemberAccessError, withOfficeWrite } from '../../tenancy'
import { mailOutboxQueue } from './mail-outbox-worker'
import { clearAssignedRide } from './ride-change'
import { deliverStagedWorkOrder, readAssignedWorkOrder, stageWorkOrder } from './work-order'

/**
 * How the member is leaving the driver role.
 * `keep` is a role body that is not a departure (driver to driver). It
 * writes nothing here; the auth step still applies its own rules.
 */
type ReleasePlan = 'removal' | 'role_change' | 'keep'

interface ReleaseWrite {
  readonly released: number
  readonly staged: readonly StagedWorkOrder[]
}

const nothing: ReleaseWrite = { released: 0, staged: [] }

const memberRows = z.object({
  rows: z.array(z.object({ role: z.string() })),
})

const rideRows = z.object({
  rows: z.array(z.object({
    id: z.uuid(),
    version: z.coerce.number().int(),
  })),
})

/**
 * Release the future Rides of a driver who is leaving, then return how
 * many Rides moved. One app transaction, before the caller's locked auth
 * transaction (ADR-0068): the auth role cannot write schema `app`.
 *
 * An admin session is required here, not only by the caller. The Tenant
 * is the session's. A refused case — not an admin, the caller themselves,
 * a target who is not a driver of this Tenant, or a new role that is
 * still driver — writes no Ride, no Driver, and no outbox row.
 *
 * Pickup is compared with `transaction_timestamp()`. A pickup at that
 * instant has not started later, so it stays for the office to close.
 * Finished, cancelled, and handed-off Rides are not in `assigned` or
 * `accepted`, so they stay. A Driver with no member is not selected.
 *
 * The clear is the manual one: unassigned, Driver and Vehicle cleared,
 * Transfer version moved on, `ride.cleared`. The Driver row is not
 * archived. The link, and on removal the email, are cleared by the
 * Drivers module on this same transaction. Removal records no work
 * order. A role change keeps the email and records `no_longer_yours`
 * for each released Ride on this same transaction. The first send
 * waits until that commit; a send that throws does not undo the release.
 */
export async function releaseDepartingDriver(
  headers: Headers,
  targetUserId: string,
  raw: unknown,
  intent: 'removal' | 'role_change',
): Promise<number> {
  const saved = intent === 'role_change'
    ? await withOfficeWrite(headers, raw, parseDepartureRole, ({ actor, context, transaction }, plan) =>
        writeRelease(transaction, context, actor.userId, actor, targetUserId, plan))
    : await withOfficeWrite(headers, raw, () => undefined, ({ actor, context, transaction }) =>
        writeRelease(transaction, context, actor.userId, actor, targetUserId, 'removal'))
  await deliverReleased(headers, saved.staged)
  return saved.released
}

/**
 * The role body, parsed before the transaction, the same way the auth
 * step parses it. Anything else is 400 and writes nothing. Driver to
 * driver is not a departure.
 */
function parseDepartureRole(raw: unknown): ReleasePlan {
  const parsed = changeMemberRoleBodySchema.safeParse(raw)
  if (!parsed.success)
    throw new MemberAccessError(400)
  return parsed.data.role === 'admin' || parsed.data.role === 'dispatcher' ? 'role_change' : 'keep'
}

async function writeRelease(
  transaction: TenantTransaction,
  context: TenantContext,
  actorUserId: string,
  actor: RoleActor,
  targetUserId: string,
  plan: ReleasePlan,
): Promise<ReleaseWrite> {
  // The same 403 the member routes already return. Checked before any read
  // that would tell a dispatcher whether the target exists.
  adminOnly(actor)
  // Self-removal and a non-departure return without writing. The auth
  // step still refuses self and still applies a same-role update.
  if (actorUserId === targetUserId || plan === 'keep')
    return nothing

  const members = memberRows.parse(await transaction.execute(sql`
    select role
    from app.tenant_member
    where user_id = ${targetUserId}
  `))
  // Not a member of this Tenant, or not a driver: the auth step 404s or
  // changes the other role. Neither releases.
  if (members.rows.length !== 1 || members.rows[0]?.role !== 'driver')
    return nothing

  const staged: StagedWorkOrder[] = []
  let queue: Awaited<ReturnType<typeof mailOutboxQueue>> | undefined
  // The Driver row is locked first, then these Rides. Assign locks the
  // Transfer and does not lock the Driver, so this order does not deadlock.
  const released = await unlinkDepartingDriver(
    transaction,
    actor,
    actorUserId,
    targetUserId,
    plan === 'removal',
    async (driverId) => {
      const rides = await lockDepartingRides(transaction, actor, driverId)
      for (const ride of rides) {
        const cleared = await clearAssignedRide(transaction, actor, actorUserId, ride.id, ride.version)
        // Removal sends nothing and records nothing. The email is cleared
        // with the link, so a later retry would have no address either.
        if (plan !== 'role_change')
          continue
        queue ??= await mailOutboxQueue()
        const order = await readAssignedWorkOrder(transaction, cleared.ride.id, cleared.released)
        staged.push(await stageWorkOrder(transaction, actor, order, 'no_longer_yours', { queue, context }))
      }
      return rides.length
    },
  )
  return { released, staged }
}

/**
 * Future assigned and accepted Rides of this Driver, locked with their
 * Transfer. A pickup equal to the transaction instant stays: it has not
 * started later. The member routes' release is the caller. The RLS suite
 * calls this too, so a change from `>` to `>=` fails that test.
 */
export async function lockDepartingRides(
  transaction: TenantTransaction,
  actor: RoleActor,
  driverId: string,
): Promise<{ id: string, version: number }[]> {
  // Releasing a departing Driver's Rides is Admin only, before the lock (ADR-0050).
  adminOnly(actor)
  const rides = rideRows.parse(await hideDatabaseError(() => transaction.execute(sql`
    select r.id,
           t.version
    from app.rides as r
    join app.transfers as t
      on t.id = r.transfer_id and t.tenant_id = r.tenant_id
    where r.driver_id = ${driverId}
      and r.state in ('assigned', 'accepted')
      and t.pickup_at > transaction_timestamp()
    order by t.pickup_at, r.id
    for update of t, r
  `), 'Departing driver release failed'))
  return rides.rows
}

/**
 * The first attempt, after the release has committed. A throw is logged
 * and swallowed: the Rides are already unassigned, and the auth step
 * still has to run. The outbox row remains for the retry.
 */
async function deliverReleased(headers: Headers, staged: readonly StagedWorkOrder[]): Promise<void> {
  if (staged.length === 0)
    return
  const mailer = mailerForApp(loadAppEnv())
  for (const order of staged) {
    try {
      await deliverStagedWorkOrder(headers, order, mailer)
    }
    catch (error) {
      getLogger().warn({
        event: 'work_order.email_failed',
        ...(order.entryId === null ? {} : { entryId: order.entryId }),
        err: { type: error instanceof Error ? error.name : 'Error' },
      })
    }
  }
}
