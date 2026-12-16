import type { SQL } from 'drizzle-orm'
import type { AssignRide, Ride, RosterVehicleSuggestion, ScheduleClash } from '../../../../shared'
import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { assignTransitionAllowed, calendarDateInTimeZone, RIDE_ASSIGNMENT_FIELDS, RosterInputError } from '../../../../shared'
import { hideDatabaseError } from '../../../core/index'
import { appendAuditEntry } from '../../audit'
import { lockTenantCapacity } from '../../capacity'
import { driverAssignState, driverIsInTenant } from '../../drivers'
import { vehicleIdForDriverOnDate } from '../../roster'
import { loadTenantSettings, TenantSettingsMissingError } from '../../tenancy'
import { vehiclePresence, vehiclePresenceForAssign } from '../../vehicles'
import { checkRideCapacity } from './capacity-check'
import { claimTransferVersion, lockTransferRide, refuseStaleVersion } from './transfer-version'

const assignedRows = z.object({
  rows: z.array(z.object({
    id: z.uuid(),
    transferId: z.uuid(),
    state: z.literal('assigned'),
    driverId: z.uuid(),
    vehicleId: z.uuid(),
    mustAccept: z.boolean(),
  })),
})

const pickupRows = z.object({
  rows: z.array(z.object({
    id: z.uuid(),
    pickupAt: z.unknown(),
  })),
})

/** The Ride, the Driver, or the Vehicle is not in this Tenant. Another Tenant's id looks the same. */
export class RideNotFoundError extends Error {
  readonly statusCode = 404

  constructor() {
    super('Not Found')
    this.name = 'RideNotFoundError'
  }
}

/** The Driver is archived. The name is not in the message. */
export class RideDriverArchivedError extends Error {
  readonly statusCode = 409
  readonly code = 'ride_driver_archived'

  constructor() {
    super('Conflict')
    this.name = 'RideDriverArchivedError'
  }
}

/** The Vehicle is archived. The plate is not in the message. */
export class RideVehicleArchivedError extends Error {
  readonly statusCode = 409
  readonly code = 'ride_vehicle_archived'

  constructor() {
    super('Conflict')
    this.name = 'RideVehicleArchivedError'
  }
}

/**
 * The Ride is not `unassigned`, including when a concurrent assign already won.
 * Nothing was written.
 */
export class RideNotUnassignedError extends Error {
  readonly statusCode = 409
  readonly code = 'ride_not_unassigned'

  constructor() {
    super('Conflict')
    this.name = 'RideNotUnassignedError'
  }
}

/**
 * Assign a Driver and a Vehicle to one unassigned Ride, and append
 * `ride.assigned` on this transaction. The entry names the actor and the
 * field names. It does not store a plate, a phone, or the must-accept value.
 * The copy is the Driver's setting at this call. A later change to the Driver
 * does not update this Ride: this statement does not join `app.drivers` on write.
 * The Driver row and the Vehicle row are read `for share` on this transaction.
 * A must-accept correction and archive take `for update`, so neither can commit
 * between the read and the Ride update.
 * An archived Driver is not a new assignment. The name stays on the row.
 * The caller has already required a dispatcher or an admin.
 * The opened version is claimed with the assignment. A mismatch writes nothing.
 */
export async function assignUnassignedRide(
  transaction: TenantTransaction,
  actorUserId: string,
  actor: RoleActor,
  input: AssignRide,
): Promise<{ ride: Ride, relocationWarnings: ScheduleClash[] }> {
  const current = await lockTransferRide(transaction, input.rideId, 'Ride assignment failed')
  if (!current)
    throw new RideNotFoundError()
  // Stale before the state check: a colleague's save is not "already assigned".
  refuseStaleVersion(current.version, input.version)
  if (!assignTransitionAllowed(current.state))
    throw new RideNotUnassignedError()

  // ADR-0034: after the row lock and the refusals above, before the Driver read.
  await lockTenantCapacity(transaction, actor)
  const driver = await driverAssignState(transaction, actor, input.driverId)
  if (driver === null)
    throw new RideNotFoundError()
  if (driver.archived)
    throw new RideDriverArchivedError()

  const presence = await vehiclePresenceForAssign(transaction, actor, input.vehicleId)
  if (presence === 'missing')
    throw new RideNotFoundError()
  if (presence === 'archived')
    throw new RideVehicleArchivedError()

  const capacity = await checkRideCapacity(transaction, actor, {
    rideId: input.rideId,
    driverId: input.driverId,
    vehicleId: input.vehicleId,
    confirm: input.confirm === true,
    blockFullyBooked: true,
  })
  const relocationWarnings = capacity.relocationWarnings

  // The share lock held both fields. The update does not read the Driver again.
  // The version claim and this update commit together. A lost claim rolls the Ride back.
  const mustAccept = driver.mustAccept
  await claimTransferVersion(transaction, current.transferId, input.version, actorUserId, 'Ride assignment failed')
  const updated = assignedRows.parse(await runRideStep(transaction, sql`
    update app.rides
    set state = 'assigned',
        driver_id = ${input.driverId},
        vehicle_id = ${input.vehicleId},
        must_accept = ${mustAccept}
    where id = ${input.rideId}
      and state = 'unassigned'
    returning
      id,
      transfer_id as "transferId",
      state,
      driver_id as "driverId",
      vehicle_id as "vehicleId",
      must_accept as "mustAccept"
  `, 'Ride assignment failed')).rows[0]
  // The locked row was unassigned. Zero rows means a concurrent assign committed first.
  if (!updated)
    throw new RideNotUnassignedError()

  await hideDatabaseError(() => appendAuditEntry(transaction, actor, {
    action: 'ride.assigned',
    actorUserId,
    subjectUserId: null,
    data: {
      rideId: updated.id,
      driverId: updated.driverId,
      vehicleId: updated.vehicleId,
      fields: [...RIDE_ASSIGNMENT_FIELDS],
    },
  }), 'Ride assignment failed')
  return { ride: updated, relocationWarnings }
}

/**
 * The Vehicle the roster gives this Driver on the Ride's pickup day, in the
 * Tenant time zone. Archived Vehicles are skipped. A missing roster row is
 * none. This read does not write a Ride, and a later roster change does not
 * either: the roster module has no ride table.
 */
export async function suggestRosterVehicle(
  transaction: TenantTransaction,
  actor: RoleActor,
  rideId: string,
  driverId: string,
): Promise<RosterVehicleSuggestion> {
  const ride = pickupRows.parse(await runRideStep(transaction, sql`
    select r.id, t.pickup_at as "pickupAt"
    from app.rides as r
    join app.transfers as t on t.id = r.transfer_id and t.tenant_id = r.tenant_id
    where r.id = ${rideId}
  `, 'Ride read failed')).rows[0]
  if (!ride)
    throw new RideNotFoundError()

  if (!await runRideRead(() => driverIsInTenant(transaction, actor, driverId)))
    throw new RideNotFoundError()

  const settings = await runRideRead(() => loadTenantSettings(transaction, actor))
  const day = calendarDateInTimeZone(settings.timeZone, toInstantDate(ride.pickupAt))
  const vehicleId = await runRideRead(() => vehicleIdForDriverOnDate(transaction, actor, driverId, day))
  if (vehicleId === null)
    return { vehicleId: null }
  // A row already stored can name a Vehicle archived later. The suggestion skips it.
  if (await runRideRead(() => vehiclePresence(transaction, actor, vehicleId)) !== 'active')
    return { vehicleId: null }
  return { vehicleId }
}

/**
 * Run one statement on this Ride. Every failure becomes a fixed message.
 * Drizzle copies the bound parameters into `Error.message`, and that text
 * is not redacted, so the original error is never rethrown. A ride id in
 * that text would otherwise land in the log.
 */
function runRideStep(transaction: TenantTransaction, query: SQL, failure: string): Promise<unknown> {
  return hideDatabaseError(() => transaction.execute(query), failure)
}

function keepRideReadError(error: unknown): boolean {
  return error instanceof RosterInputError || error instanceof TenantSettingsMissingError
}

/**
 * Run one module read on the pre-fill. A database failure becomes a fixed
 * message, for the same reason as `runRideStep`. A roster input error and a
 * missing settings row already use fixed messages, so those stay.
 */
function runRideRead<T>(step: () => Promise<T>): Promise<T> {
  return hideDatabaseError(step, 'Ride read failed', { passthrough: keepRideReadError })
}

/** node-pg may return a Date or a timestamp string. The day is read from the instant. */
function toInstantDate(value: unknown): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime()))
      throw new Error('Ride pickup is not a timestamp.')
    return value
  }
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (Number.isNaN(parsed.getTime()))
      throw new Error('Ride pickup is not a timestamp.')
    return parsed
  }
  throw new Error('Ride pickup is not a timestamp.')
}
