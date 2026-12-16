import type { SQL } from 'drizzle-orm'
import type { CorrectedTransferResult, CreateTransfer, RecordedTransfer, ScheduleClash, TransferCorrectionField } from '../../../../shared'
import type { Logger, TenantTransaction } from '../../../core/index'
import type { Mailer, RoleActor } from '../../tenancy'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { changedTransferFields, correctionChangesRoute, correctionClearsPartnerConfirmation, correctionReturnsAcceptedRide, flightNumberChangeClearsLanding, officeCanCorrectTransfer, officeGroupPassengerCount, parseCorrectTransfer, paymentMethodSchema, RIDE_ACCEPTED_FIELDS, rideStateSchema, ROUTE_TRANSFER_FIELDS, TRANSFER_CORRECTION_FIELDS, TransferInputError } from '../../../../shared'
import { hideDatabaseError, loadAppEnv } from '../../../core/index'
import { appendAuditEntry } from '../../audit'
import { correctionMovesWindow, lockTenantCapacity, tenantCapacityMinutes } from '../../capacity'
import { ClientNotFoundError, loadClients } from '../../clients'
import { lockOpenInvoice } from '../../invoicing'
import { loadLocation, LocationArchivedError } from '../../locations'
import { mailerForApp, officeOnly, withOfficeWrite } from '../../tenancy'
import { correctionBlockedByInvoice } from '../application/issue-invoice'
import { cancellableRideStatesSql } from './cancellable-ride-states'
import { checkRideCapacity, transferFullyBooked } from './capacity-check'
import { mailOutboxQueue } from './mail-outbox-worker'
import { appendPartnerConfirmationCleared } from './partner-confirmation'
import { ExtraVehicleCountError, ExtraVehiclePriceError, TransferInvoicedError, TransferNotCorrectableError, TransferNotFoundError } from './transfer-errors'
import { refuseStaleVersion, StaleSaveError } from './transfer-version'
import { toInstant, toPrice } from './transfers'
import { requireLiveVehicleClass } from './vehicle-class'
import { deliverStagedWorkOrder, readAssignedWorkOrder, stageWorkOrder } from './work-order'

export { ExtraVehicleCountError, ExtraVehiclePriceError, TransferInvoicedError, TransferNotCorrectableError, TransferNotFoundError, TransferNotMainError, VehicleClassArchivedError, VehicleClassNotFoundError } from './transfer-errors'

const lockedRows = z.object({
  rows: z.array(z.object({
    id: z.uuid(),
    clientId: z.uuid(),
    pickupAt: z.unknown(),
    startLocationId: z.uuid(),
    endLocationId: z.uuid(),
    passengerCount: z.number().int(),
    guestName: z.string(),
    flightNumber: z.string().nullable(),
    price: z.union([z.string(), z.number()]),
    payment: paymentMethodSchema,
    airportMark: z.boolean(),
    luggageCount: z.number().int(),
    childSeatCount: z.number().int(),
    note: z.string().nullable(),
    tabla: z.string(),
    clientReference: z.string().nullable(),
    vehicleClassId: z.uuid().nullable(),
    mainTransferId: z.uuid().nullable(),
    groupPassengerCount: z.number().int().nullable(),
    rideId: z.uuid(),
    state: rideStateSchema,
    driverId: z.uuid().nullable(),
    vehicleId: z.uuid().nullable(),
    mustAccept: z.boolean().nullable(),
    landingAt: z.unknown().nullable(),
    version: z.number().int(),
    partnerId: z.uuid().nullable(),
    partnerConfirmed: z.boolean(),
  })),
})

type LockedTransfer = z.infer<typeof lockedRows>['rows'][number]

/** One unfinished extra vehicle this correction changed. A null Driver sends no work order. */
interface ExtraVehicleNotice {
  readonly rideId: string
  readonly driverId: string | null
}

/** A locked extra vehicle whose route fields differ from the main Transfer. */
interface PlannedExtra {
  readonly row: LockedTransfer
  readonly input: CreateTransfer
  readonly fields: TransferCorrectionField[]
  readonly clearLanding: boolean
  readonly occupation: { driverId: string, vehicleId: string } | null
}

const writtenRows = z.object({
  rows: z.array(z.object({
    id: z.uuid(),
    transferId: z.uuid(),
    state: rideStateSchema,
    driverId: z.uuid().nullable(),
    vehicleId: z.uuid().nullable(),
    mustAccept: z.boolean().nullable(),
  })),
})

/**
 * Accepts a Transfer id and the same body as a new Transfer, plus an optional
 * `confirm`. A bad id or a bad body throws first, so the caller does not open
 * a session. `confirm` is only for a true overlap the office has already seen.
 * The record route does not accept it.
 */
function parseCorrect(transferId: unknown, body: unknown): { id: string, input: CreateTransfer, confirm: boolean, version: number, groupPassengerCount: number | null, applyToExtraVehicles: boolean } {
  const id = z.uuid().safeParse(transferId)
  if (!id.success)
    throw new TransferInputError()
  const parsed = parseCorrectTransfer(body)
  return {
    id: id.data,
    input: parsed.input,
    confirm: parsed.confirm,
    version: parsed.version,
    groupPassengerCount: parsed.groupPassengerCount,
    applyToExtraVehicles: parsed.applyToExtraVehicles,
  }
}

/**
 * Correct a Transfer. The body is parsed first. A driver is refused and the
 * booking is unchanged. A finished Ride is refused. A save that matches the
 * stored booking writes nothing. A change of pickup, start, end, or flight
 * number on an accepted Ride returns it to assigned and keeps the Driver,
 * the Vehicle, and the copied flag. Spacing or case of the same designator
 * does not. A different designator also clears the landing time,
 * the expected arrival, and the memory of what the Driver was told.
 * A pickup move, or a flight-number change that moves the occupied end,
 * is judged like assign when the Ride already has a Driver. A true overlap
 * writes nothing unless `confirm` is set. A tight gap is returned and does
 * not refuse. After the booking commits, the current Driver is mailed one
 * work order with status changed when a mailed fact changed. A price change
 * mails only while payment is cash. A Client reference change mails. The
 * group's ordered passenger count does not. A Ride with no Driver sends nothing. A
 * rejected send leaves the correction. Tests pass a mailer. The address
 * is not on the result.
 *
 * `applyToExtraVehicles` copies the changed pickup, start and end Locations,
 * and flight onto every unfinished extra vehicle in the same transaction.
 * Each one is corrected as its own Transfer. One `confirm` covers the whole
 * group. A refusal writes nothing for any Transfer in the group (ADR-0054).
 */
export async function correctTransfer(
  headers: Headers,
  rawId: unknown,
  rawBody: unknown,
  delivery?: { mailer: Mailer, logger?: Logger },
): Promise<CorrectedTransferResult> {
  const queue = await mailOutboxQueue()
  const saved = await withOfficeWrite(headers, rawBody, body => parseCorrect(rawId, body), async ({ actor, context, transaction }, parsed) => {
    officeOnly(actor)
    const corrected = await correctTransferForOffice(transaction, actor.userId, actor, parsed.id, parsed.input, parsed.confirm, parsed.version, parsed.groupPassengerCount, parsed.applyToExtraVehicles)
    // The main Transfer first, then each extra vehicle a route copy changed.
    // An unassigned or handed-off Ride has nobody to mail.
    const staged: Array<Awaited<ReturnType<typeof stageWorkOrder>>> = []
    const mailed = [
      ...(corrected.notify && corrected.recorded.ride.driverId !== null
        ? [{ rideId: corrected.recorded.ride.id, driverId: corrected.recorded.ride.driverId }]
        : []),
      ...corrected.extraNotices.filter(extra => extra.driverId !== null),
    ]
    for (const ride of mailed) {
      const order = await readAssignedWorkOrder(transaction, ride.rideId)
      staged.push(await stageWorkOrder(transaction, actor, order, 'changed', { queue, context }))
    }
    return {
      recorded: corrected.recorded,
      staged,
      relocationWarnings: corrected.relocationWarnings,
      fullyBooked: corrected.fullyBooked,
      unfinishedExtraVehicleCount: corrected.unfinishedExtraVehicleCount,
      partnerConfirmationsCleared: corrected.partnerConfirmationsCleared,
    }
  })
  const mailer = delivery?.mailer ?? mailerForApp(loadAppEnv())
  const workOrders = []
  for (const staged of saved.staged)
    workOrders.push(await deliverStagedWorkOrder(headers, staged, mailer, delivery?.logger))
  return {
    ...saved.recorded,
    workOrders,
    relocationWarnings: saved.relocationWarnings,
    fullyBooked: saved.fullyBooked,
    unfinishedExtraVehicleCount: saved.unfinishedExtraVehicleCount,
    partnerConfirmationsCleared: saved.partnerConfirmationsCleared,
  }
}

/**
 * The office correction, on the caller's transaction. The role allow-list
 * has already run. The audit rows commit with the writes. `notify` is true
 * when the current Driver should receive one changed work order after commit.
 * `relocationWarnings` is empty when the occupied window did not move.
 * `unfinishedExtraVehicleCount` is the notice for a route change of a main
 * Transfer that was not copied onto its extra vehicles. It is zero when
 * the office applied that change, and zero otherwise.
 * `extraNotices` are the unfinished extra vehicles this save changed.
 * `partnerConfirmationsCleared` counts handed-off Rides whose confirmation
 * was set and this save cleared. A waiting handoff adds nothing.
 */
export async function correctTransferForOffice(
  transaction: TenantTransaction,
  actorUserId: string,
  actor: RoleActor,
  transferId: string,
  input: CreateTransfer,
  confirm: boolean,
  version: number,
  groupPassengerCount: number | null,
  applyToExtraVehicles: boolean,
): Promise<{ recorded: RecordedTransfer, notify: boolean, relocationWarnings: ScheduleClash[], fullyBooked: boolean, unfinishedExtraVehicleCount: number, extraNotices: ExtraVehicleNotice[], partnerConfirmationsCleared: number }> {
  const current = await lockTransfer(transaction, transferId)
  if (!current)
    throw new TransferNotFoundError()
  // A mismatch is refused before the closed-Ride rule, even when the body
  // matches the stored booking. A form that still holds this version and
  // finds the Ride finished is the existing closed error.
  refuseStaleVersion(current.version, version)
  // A done Ride stays closed unless an invoice is open. The invoice lock
  // is the same order as an issue: the Transfer row, then the invoice row.
  const openInvoice = await lockOpenInvoice(transaction, actor, transferId)
  if (!officeCanCorrectTransfer(current.state))
    throw new TransferNotCorrectableError()
  // An extra vehicle keeps Price 0 and has no group count. Either refusal
  // writes nothing, including when the rest of the body matches the row.
  if (current.mainTransferId !== null && input.price !== '0.00')
    throw new ExtraVehiclePriceError()
  if (current.mainTransferId !== null && groupPassengerCount !== null)
    throw new ExtraVehicleCountError()

  await requireLiveBooking(transaction, actor, input)
  const stored = toBooking(current)
  const changed = changedTransferFields(stored, input)
  // Absent leaves the stored count. A sent number that differs is a change
  // of the main Transfer only. The column value, not the office read, is
  // what "differs" means: empty stays empty until a number is sent.
  const groupChanged = groupPassengerCount !== null && groupPassengerCount !== current.groupPassengerCount
  const fields = TRANSFER_CORRECTION_FIELDS.filter(field => changed.includes(field) || (groupChanged && field === 'groupPassengerCount'))
  const nextGroup = groupPassengerCount ?? current.groupPassengerCount
  if (fields.length === 0)
    return { recorded: toRecorded(current, stored), notify: false, relocationWarnings: [], fullyBooked: false, unfinishedExtraVehicleCount: 0, extraNotices: [], partnerConfirmationsCleared: 0 }
  // Client, price, and payment stay while the invoice locks them. The
  // throw is before any write, so the version and the audit stay put.
  if (correctionBlockedByInvoice(openInvoice, fields))
    throw new TransferInvoicedError()

  // A different designator throws away the landing, the expected arrival,
  // and the will-not-arrive memory (ADR-0028). The occupation check reads
  // the row after this write, so a 409 rolls the clear back with the booking.
  const clearLanding = flightNumberChangeClearsLanding(stored.flightNumber, input.flightNumber)
  // Lock unfinished extra vehicles after the main Transfer and before the
  // Tenant capacity lock. A finished extra vehicle is not in this read.
  // The flag on an extra vehicle, or on a save that does not change the
  // route, locks nothing (ADR-0054).
  const applyRoute = current.mainTransferId === null && applyToExtraVehicles && correctionChangesRoute(changed)
  const lockedExtras = applyRoute ? await lockUnfinishedExtraTransfers(transaction, current.id) : []
  const planned: PlannedExtra[] = []
  for (const extra of lockedExtras) {
    const extraStored = toBooking(extra)
    const next = applyRouteFields(extraStored, input, changed)
    const extraFields = changedTransferFields(extraStored, next)
    // Already holding these values. The version stays, and there is no audit row.
    if (extraFields.length === 0)
      continue
    const extraClear = flightNumberChangeClearsLanding(extraStored.flightNumber, next.flightNumber)
    planned.push({
      row: extra,
      input: next,
      fields: extraFields,
      clearLanding: extraClear,
      occupation: await occupiedWindowMoves(transaction, actor, extra, next, extraClear),
    })
  }
  const occupation = await occupiedWindowMoves(transaction, actor, current, input, clearLanding)
  // ADR-0034: only a judged correction is a capacity write. The lock comes
  // after the Transfer locks and the refusals above, before another Ride is read.
  if (occupation || planned.some(extra => extra.occupation !== null))
    await lockTenantCapacity(transaction, actor)
  await writeTransfer(transaction, transferId, input, clearLanding, version, actorUserId, nextGroup, true)
  const capacity = occupation
    ? await checkRideCapacity(transaction, actor, {
        rideId: current.rideId,
        driverId: occupation.driverId,
        vehicleId: occupation.vehicleId,
        confirm,
        // A correction is never refused as fully booked. It warns instead.
        blockFullyBooked: false,
      })
    : null
  let relocationWarnings = capacity?.relocationWarnings ?? []
  let fullyBooked = capacity !== null
    ? capacity.fullyBooked
    : await transferFullyBooked(transaction, actor, {
        rideId: current.rideId,
        pickupAt: new Date(input.pickupAt),
        landingAt: clearLanding || current.landingAt == null ? null : new Date(toInstant(current.landingAt)),
        driverId: current.driverId,
        vehicleId: current.vehicleId,
      })
  const returned = correctionReturnsAcceptedRide(current.state, changed, {
    before: stored.flightNumber,
    after: input.flightNumber,
  })
  const ride = returned
    ? await returnAcceptedRide(transaction, current.rideId)
    : {
        id: current.rideId,
        transferId: current.id,
        state: current.state,
        driverId: current.driverId,
        vehicleId: current.vehicleId,
        mustAccept: current.mustAccept,
      }

  await appendCorrected(transaction, actor, actorUserId, {
    transferId: current.id,
    rideId: ride.id,
    clientId: input.clientId,
    startLocationId: input.startLocationId,
    endLocationId: input.endLocationId,
    fields,
  })
  if (returned && ride.driverId)
    await appendReturned(transaction, actor, actorUserId, ride.id, ride.driverId)

  // The correction entry above is unchanged. This one is written only when
  // a confirmation that was set is cleared, on this same transaction.
  let partnerConfirmationsCleared = 0
  if (await clearPartnerConfirmationIfAgreed(transaction, actor, actorUserId, current, changed, stored.flightNumber, input.flightNumber))
    partnerConfirmationsCleared += 1

  const extraNotices: ExtraVehicleNotice[] = []
  for (const extra of planned) {
    // The extra vehicle's opened version is not compared. The row lock is
    // the claim, and the version still rises (ADR-0046, ADR-0054).
    await writeTransfer(transaction, extra.row.id, extra.input, extra.clearLanding, extra.row.version, actorUserId, extra.row.groupPassengerCount, false)
    if (extra.occupation) {
      const extraCapacity = await checkRideCapacity(transaction, actor, {
        rideId: extra.row.rideId,
        driverId: extra.occupation.driverId,
        vehicleId: extra.occupation.vehicleId,
        confirm,
        blockFullyBooked: false,
      })
      relocationWarnings = [...relocationWarnings, ...extraCapacity.relocationWarnings]
      fullyBooked = fullyBooked || extraCapacity.fullyBooked
    }
    else {
      fullyBooked = fullyBooked || await transferFullyBooked(transaction, actor, {
        rideId: extra.row.rideId,
        pickupAt: new Date(extra.input.pickupAt),
        landingAt: extra.clearLanding || extra.row.landingAt == null ? null : new Date(toInstant(extra.row.landingAt)),
        driverId: extra.row.driverId,
        vehicleId: extra.row.vehicleId,
      })
    }
    const extraReturned = correctionReturnsAcceptedRide(extra.row.state, extra.fields, {
      before: extra.row.flightNumber,
      after: extra.input.flightNumber,
    })
    const extraRide = extraReturned
      ? await returnAcceptedRide(transaction, extra.row.rideId)
      : {
          id: extra.row.rideId,
          transferId: extra.row.id,
          state: extra.row.state,
          driverId: extra.row.driverId,
          vehicleId: extra.row.vehicleId,
          mustAccept: extra.row.mustAccept,
        }
    await appendCorrected(transaction, actor, actorUserId, {
      transferId: extra.row.id,
      rideId: extraRide.id,
      clientId: extra.input.clientId,
      startLocationId: extra.input.startLocationId,
      endLocationId: extra.input.endLocationId,
      fields: extra.fields,
    })
    if (extraReturned && extraRide.driverId)
      await appendReturned(transaction, actor, actorUserId, extraRide.id, extraRide.driverId)
    // Each extra vehicle is judged on the fields this copy actually changed.
    if (await clearPartnerConfirmationIfAgreed(transaction, actor, actorUserId, extra.row, extra.fields, extra.row.flightNumber, extra.input.flightNumber))
      partnerConfirmationsCleared += 1
    extraNotices.push({
      rideId: extraRide.id,
      driverId: extraRide.driverId,
    })
  }

  // Left off, a route change reaches only this Transfer. The count is the
  // unfinished extra vehicles that still have the previous route. Applying
  // the same fields reports zero: the office asked for the copy.
  const unfinishedExtraVehicleCount = !applyRoute && current.mainTransferId === null && correctionChangesRoute(changed)
    ? await countUnfinishedExtraVehicles(transaction, current.id)
    : 0

  return {
    recorded: {
      transfer: presentTransfer(current.id, input, current.mainTransferId, nextGroup),
      ride,
    },
    // A mailed fact is the list in ADR-0026, plus a Client reference change
    // (ADR-0054). The price mails only while the Driver collects cash. The
    // group's ordered passenger count is not a work-order fact (ADR-0054).
    // The vehicle class is not a work-order fact (ADR-0071). A done Ride is
    // already finished. Correcting it does not mail a work order.
    notify: current.state !== 'done' && fields.some(field => field !== 'groupPassengerCount' && field !== 'vehicleClassId' && (field !== 'price' || input.payment === 'cash')),
    relocationWarnings,
    fullyBooked,
    unfinishedExtraVehicleCount,
    extraNotices,
    partnerConfirmationsCleared,
  }
}

/**
 * Unfinished extra vehicles of this main Transfer, on any day. Done,
 * no-show, and cancelled are finished and are not counted. That is the
 * cancellable set (ADR-0005, ADR-0048), the same filter as the day list.
 * An extra vehicle has none of its own.
 */
async function countUnfinishedExtraVehicles(transaction: TenantTransaction, transferId: string): Promise<number> {
  const counted = z.object({
    rows: z.array(z.object({ count: z.number().int().nonnegative() })),
  }).parse(await runStep(transaction, sql`
    select count(*)::int as count
    from app.transfers as extra
    join app.rides as extra_ride
      on extra_ride.transfer_id = extra.id
     and extra_ride.tenant_id = extra.tenant_id
    where extra.link = ${transferId}
      and extra.tenant_id = (select tenant_id from app.transfers where id = ${transferId})
      and extra_ride.state in (${cancellableRideStatesSql})
  `))
  return counted.rows[0]?.count ?? 0
}

/**
 * The Driver and Vehicle already on an assigned or accepted Ride, when this
 * save moves the occupied window. A guest, a place, or a spacing change of
 * the same flight designator does not. An unassigned Ride is not judged.
 * Whether the window moves is capacity's rule (ADR-0029, ADR-0034).
 */
async function occupiedWindowMoves(
  transaction: TenantTransaction,
  actor: RoleActor,
  current: LockedTransfer,
  input: CreateTransfer,
  clearLanding: boolean,
): Promise<{ driverId: string, vehicleId: string } | null> {
  // A handed-off Ride has no Driver and no Vehicle, so a correction is not judged (ADR-0048).
  if (current.driverId === null || current.vehicleId === null)
    return null
  if (current.state !== 'assigned' && current.state !== 'accepted')
    return null
  const beforeLanding = current.landingAt == null ? null : new Date(toInstant(current.landingAt))
  const moves = await correctionMovesWindow(
    tenantCapacityMinutes(transaction, actor),
    actor,
    { pickupAt: new Date(toInstant(current.pickupAt)), landingAt: beforeLanding },
    { pickupAt: new Date(input.pickupAt), landingAt: clearLanding ? null : beforeLanding },
  )
  return moves ? { driverId: current.driverId, vehicleId: current.vehicleId } : null
}

/** A hidden Location cannot be written onto the booking. The Client has to exist. */
async function requireLiveBooking(transaction: TenantTransaction, actor: RoleActor, input: CreateTransfer): Promise<void> {
  const client = (await loadClients(transaction, actor)).find(row => row.id === input.clientId)
  if (!client)
    throw new ClientNotFoundError()
  const start = await loadLocation(transaction, actor, input.startLocationId)
  if (start.archivedAt !== null)
    throw new LocationArchivedError()
  const end = await loadLocation(transaction, actor, input.endLocationId)
  if (end.archivedAt !== null)
    throw new LocationArchivedError()
  // Before the empty-change return, so an unchanged archived class is
  // refused and the version stays where it was (ADR-0071).
  await requireLiveVehicleClass(transaction, actor, input.vehicleClassId)
}

const lockedTransferColumns = sql`
  t.id,
  t.client_id as "clientId",
  t.pickup_at as "pickupAt",
  t.start_location_id as "startLocationId",
  t.end_location_id as "endLocationId",
  t.passenger_count as "passengerCount",
  t.guest_name as "guestName",
  t.flight_number as "flightNumber",
  t.price,
  t.payment,
  t.airport_mark as "airportMark",
  t.luggage_count as "luggageCount",
  t.child_seat_count as "childSeatCount",
  t.note,
  t.tabla,
  t.client_reference as "clientReference",
  t.vehicle_class_id as "vehicleClassId",
  t.link as "mainTransferId",
  t.group_passenger_count as "groupPassengerCount",
  r.id as "rideId",
  r.state,
  r.driver_id as "driverId",
  r.vehicle_id as "vehicleId",
  r.must_accept as "mustAccept",
  t.landing_at as "landingAt",
  t.version,
  r.partner_id as "partnerId",
  r.partner_confirmed as "partnerConfirmed"
`

async function lockTransfer(transaction: TenantTransaction, transferId: string): Promise<LockedTransfer | undefined> {
  return lockedRows.parse(await runStep(transaction, sql`
    select ${lockedTransferColumns}
    from app.transfers as t
    join app.rides as r on r.transfer_id = t.id and r.tenant_id = t.tenant_id
    where t.id = ${transferId}
    for update
  `)).rows[0]
}

/**
 * Unfinished extra vehicles of this main Transfer, locked by Transfer id.
 * The main Transfer is already locked. Done, no-show, and cancelled are
 * not in this read, so they are not locked and not written.
 */
async function lockUnfinishedExtraTransfers(transaction: TenantTransaction, mainTransferId: string): Promise<LockedTransfer[]> {
  return lockedRows.parse(await runStep(transaction, sql`
    select ${lockedTransferColumns}
    from app.transfers as t
    join app.rides as r on r.transfer_id = t.id and r.tenant_id = t.tenant_id
    where t.link = ${mainTransferId}
      and r.state in (${cancellableRideStatesSql})
    order by t.id
    for update of t, r
  `)).rows
}

/** The pickup, start and end Locations, and flight the main Transfer changed. Every other field stays the extra vehicle's. */
function applyRouteFields(extra: CreateTransfer, main: CreateTransfer, changed: readonly string[]): CreateTransfer {
  const next = { ...extra }
  for (const field of ROUTE_TRANSFER_FIELDS) {
    if (changed.includes(field))
      copyRouteField(next, main, field)
  }
  return next
}

function copyRouteField<Field extends (typeof ROUTE_TRANSFER_FIELDS)[number]>(
  target: CreateTransfer,
  source: CreateTransfer,
  field: Field,
): void {
  target[field] = source[field]
}

function toBooking(row: LockedTransfer): CreateTransfer {
  return {
    clientId: row.clientId,
    pickupAt: toInstant(row.pickupAt),
    startLocationId: row.startLocationId,
    endLocationId: row.endLocationId,
    passengerCount: row.passengerCount,
    guestName: row.guestName,
    flightNumber: row.flightNumber,
    price: toPrice(row.price),
    payment: row.payment,
    airportMark: row.airportMark,
    luggageCount: row.luggageCount,
    childSeatCount: row.childSeatCount,
    note: row.note,
    tabla: row.tabla,
    clientReference: row.clientReference,
    vehicleClassId: row.vehicleClassId,
  }
}

function presentTransfer(
  id: string,
  booking: CreateTransfer,
  mainTransferId: string | null,
  storedGroupPassengerCount: number | null,
) {
  return {
    id,
    ...booking,
    mainTransferId,
    groupPassengerCount: officeGroupPassengerCount(mainTransferId, storedGroupPassengerCount, booking.passengerCount),
  }
}

function toRecorded(row: LockedTransfer, booking: CreateTransfer): RecordedTransfer {
  return {
    transfer: presentTransfer(row.id, booking, row.mainTransferId, row.groupPassengerCount),
    ride: {
      id: row.rideId,
      transferId: row.id,
      state: row.state,
      driverId: row.driverId,
      vehicleId: row.vehicleId,
      mustAccept: row.mustAccept,
    },
  }
}

async function writeTransfer(
  transaction: TenantTransaction,
  transferId: string,
  input: CreateTransfer,
  clearLanding: boolean,
  version: number,
  actorUserId: string,
  groupPassengerCount: number | null,
  compareVersion: boolean,
): Promise<void> {
  // The version predicate is the compare-and-swap on the Transfer the form
  // was opened for. An extra vehicle copied from the main Transfer is
  // already locked and is not compared (ADR-0046, ADR-0054). The booking
  // and the bump are one update.
  const versionPredicate = compareVersion ? sql`and version = ${version}` : sql``
  const written = z.object({ rows: z.array(z.object({ id: z.uuid() })) }).parse(await runStep(transaction, sql`
    update app.transfers
    set client_id = ${input.clientId},
        pickup_at = ${input.pickupAt},
        start_location_id = ${input.startLocationId},
        end_location_id = ${input.endLocationId},
        passenger_count = ${input.passengerCount},
        guest_name = ${input.guestName},
        flight_number = ${input.flightNumber},
        price = ${input.price},
        payment = ${input.payment},
        airport_mark = ${input.airportMark},
        luggage_count = ${input.luggageCount},
        child_seat_count = ${input.childSeatCount},
        note = ${input.note},
        tabla = ${input.tabla},
        client_reference = ${input.clientReference},
        vehicle_class_id = ${input.vehicleClassId},
        group_passenger_count = ${groupPassengerCount},
        landing_at = case when ${clearLanding} then null else landing_at end,
        expected_arrival_at = case when ${clearLanding} then null else expected_arrival_at end,
        expected_arrival_basis_at = case when ${clearLanding} then null else expected_arrival_basis_at end,
        flight_will_not_arrive = case when ${clearLanding} then false else flight_will_not_arrive end,
        flight_will_not_arrive_handed = case when ${clearLanding} then false else flight_will_not_arrive_handed end,
        version = version + 1,
        data_changed_at = now(),
        data_changed_by = ${actorUserId}
    where id = ${transferId}
      ${versionPredicate}
    returning id
  `))
  if (!written.rows[0])
    throw compareVersion ? new StaleSaveError() : new TransferNotFoundError()
}

/**
 * Sets `assigned` only while the Ride is still `accepted`. The Driver, the
 * Vehicle, and the copied flag are not rewritten. Zero rows means a
 * concurrent command won.
 */
async function returnAcceptedRide(transaction: TenantTransaction, rideId: string) {
  const updated = writtenRows.parse(await runStep(transaction, sql`
    update app.rides
    set state = 'assigned'
    where id = ${rideId}
      and state = 'accepted'
    returning
      id,
      transfer_id as "transferId",
      state,
      driver_id as "driverId",
      vehicle_id as "vehicleId",
      must_accept as "mustAccept"
  `)).rows[0]
  if (!updated)
    throw new TransferNotCorrectableError()
  return updated
}

/**
 * Clears `partner_confirmed` only when this Ride is a confirmed handoff
 * and the change is one the Partner agreed to. The update is the proof
 * the flag was set: a waiting handoff matches no row and appends nothing.
 * A refused correction never reaches this, so it clears nothing.
 */
async function clearPartnerConfirmationIfAgreed(
  transaction: TenantTransaction,
  actor: RoleActor,
  actorUserId: string,
  row: LockedTransfer,
  changed: readonly TransferCorrectionField[],
  flightBefore: string | null,
  flightAfter: string | null,
): Promise<boolean> {
  if (!correctionClearsPartnerConfirmation(row.state, row.partnerConfirmed, changed, {
    before: flightBefore,
    after: flightAfter,
  })) {
    return false
  }
  const cleared = z.object({
    rows: z.array(z.object({
      id: z.uuid(),
      partnerId: z.uuid(),
    })),
  }).parse(await runStep(transaction, sql`
    update app.rides
    set partner_confirmed = false
    where id = ${row.rideId}
      and state = 'handed_off'
      and partner_confirmed = true
      and partner_id is not null
    returning id, partner_id as "partnerId"
  `)).rows[0]
  if (!cleared)
    return false
  await appendPartnerConfirmationCleared(transaction, actor, actorUserId, cleared.id, cleared.partnerId, 'Transfer correct failed')
  return true
}

async function appendCorrected(
  transaction: TenantTransaction,
  actor: RoleActor,
  actorUserId: string,
  data: {
    transferId: string
    rideId: string
    clientId: string
    startLocationId: string
    endLocationId: string
    fields: TransferCorrectionField[]
  },
): Promise<void> {
  await hideDatabaseError(() => appendAuditEntry(transaction, actor, {
    action: 'transfer.corrected',
    actorUserId,
    subjectUserId: null,
    data: {
      ...data,
      fields: TRANSFER_CORRECTION_FIELDS.filter(field => data.fields.includes(field)),
    },
  }), 'Transfer correct failed')
}

async function appendReturned(
  transaction: TenantTransaction,
  actor: RoleActor,
  actorUserId: string,
  rideId: string,
  driverId: string,
): Promise<void> {
  await hideDatabaseError(() => appendAuditEntry(transaction, actor, {
    action: 'ride.returned_to_assigned',
    actorUserId,
    subjectUserId: null,
    data: {
      rideId,
      driverId,
      fields: [...RIDE_ACCEPTED_FIELDS],
    },
  }), 'Transfer correct failed')
}

function runStep(transaction: TenantTransaction, query: SQL): Promise<unknown> {
  return hideDatabaseError(() => transaction.execute(query), 'Transfer correct failed')
}
