import type { PaymentMethod, TransferGroupRole } from '../../../../shared'
import type { TenantTransaction } from '../../../core/index'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { paymentMethodSchema, transferGroupRole, transferPriceSchema } from '../../../../shared'
import { hideDatabaseError } from '../../../core/index'

/**
 * A Ride the linked Driver may see, before place names and the cash rule.
 * The place ids stay here so Locations are read through that module, by id.
 */
export interface UpcomingRideRow {
  readonly rideId: string
  readonly pickupAt: string
  readonly guestName: string
  readonly startLocationId: string
  readonly endLocationId: string
  readonly passengerCount: number
  readonly flightNumber: string | null
  readonly landingAt: string | null
  readonly expectedArrival: string | null
  readonly flightWillNotArrive: boolean
  readonly airportMark: boolean
  readonly clientId: string
  /** Stored reference. The phone drops a blank. The group's ordered count is not here. */
  readonly clientReference: string | null
  readonly groupRole: TransferGroupRole | null
  readonly luggageCount: number
  readonly childSeatCount: number
  readonly note: string | null
  /** Stored as '' when the Transfer has no meet sign. */
  readonly tabla: string
  readonly vehicleId: string
  readonly price: string
  readonly payment: PaymentMethod
  readonly state: 'assigned' | 'accepted'
  readonly mustAccept: boolean
}

const upcomingRowSchema = z.object({
  rideId: z.uuid(),
  pickupAt: z.unknown(),
  guestName: z.string(),
  startLocationId: z.uuid(),
  endLocationId: z.uuid(),
  passengerCount: z.number().int(),
  flightNumber: z.string().nullable(),
  landingAt: z.unknown().nullish(),
  expectedArrival: z.unknown().nullish(),
  flightWillNotArrive: z.boolean(),
  airportMark: z.boolean(),
  clientId: z.uuid(),
  clientReference: z.string().nullable(),
  mainTransferId: z.uuid().nullable(),
  // The stored ordered count. It classifies a main Transfer and is not returned.
  storedGroupPassengerCount: z.number().int().nullable(),
  luggageCount: z.number().int(),
  childSeatCount: z.number().int(),
  note: z.string().nullable(),
  tabla: z.string(),
  vehicleId: z.uuid(),
  price: z.union([z.string(), z.number()]),
  payment: paymentMethodSchema,
  state: z.enum(['assigned', 'accepted']),
  mustAccept: z.boolean(),
})

/**
 * Upcoming Rides for one Driver: `assigned` or `accepted`, soonest pickup
 * first. There is no horizon. A past Ride that is still assigned stays on
 * the phone, and so does one far ahead. Each row carries `state` and the
 * must-accept copy. RLS is tenant-only, so this `where` is what hides
 * another Driver. The caller passes the Driver linked to the session, never
 * an id from the request. The vehicle class is not selected: the Driver's
 * phone does not show it (ADR-0071).
 */
const upcomingRows = z.object({ rows: z.array(upcomingRowSchema) })

export async function loadUpcomingRidesForDriver(
  transaction: TenantTransaction,
  driverId: string,
): Promise<UpcomingRideRow[]> {
  const selected = upcomingRows.parse(await hideDatabaseError(
    () => transaction.execute(sql`
      select
        r.id as "rideId",
        t.pickup_at as "pickupAt",
        t.guest_name as "guestName",
        t.start_location_id as "startLocationId",
        t.end_location_id as "endLocationId",
        t.passenger_count as "passengerCount",
        t.flight_number as "flightNumber",
        t.landing_at as "landingAt",
        t.expected_arrival_at as "expectedArrival",
        t.flight_will_not_arrive as "flightWillNotArrive",
        t.airport_mark as "airportMark",
        t.client_id as "clientId",
        t.client_reference as "clientReference",
        t.link as "mainTransferId",
        t.group_passenger_count as "storedGroupPassengerCount",
        t.luggage_count as "luggageCount",
        t.child_seat_count as "childSeatCount",
        t.note,
        t.tabla,
        r.vehicle_id as "vehicleId",
        t.price,
        t.payment,
        r.state,
        r.must_accept as "mustAccept"
      from app.rides as r
      join app.transfers as t on t.id = r.transfer_id and t.tenant_id = r.tenant_id
      where r.driver_id = ${driverId}
        and r.state in ('assigned', 'accepted')
      order by t.pickup_at, r.id
    `),
    'Driver ride read failed',
  ))
  return selected.rows.map(toUpcomingRide)
}

function toUpcomingRide(row: z.infer<typeof upcomingRowSchema>): UpcomingRideRow {
  return {
    rideId: row.rideId,
    pickupAt: toInstant(row.pickupAt),
    guestName: row.guestName,
    startLocationId: row.startLocationId,
    endLocationId: row.endLocationId,
    passengerCount: row.passengerCount,
    flightNumber: row.flightNumber,
    landingAt: row.landingAt == null ? null : toInstant(row.landingAt),
    expectedArrival: row.expectedArrival == null ? null : toInstant(row.expectedArrival),
    flightWillNotArrive: row.flightWillNotArrive,
    airportMark: row.airportMark,
    clientId: row.clientId,
    clientReference: row.clientReference,
    groupRole: transferGroupRole(row.mainTransferId, row.storedGroupPassengerCount),
    luggageCount: row.luggageCount,
    childSeatCount: row.childSeatCount,
    note: row.note,
    tabla: row.tabla,
    vehicleId: row.vehicleId,
    price: toPrice(row.price),
    payment: row.payment,
    state: row.state,
    mustAccept: row.mustAccept,
  }
}

/** node-pg may return a Date or a timestamp string. The API always uses ISO-8601 UTC. */
function toInstant(value: unknown): string {
  if (value instanceof Date)
    return value.toISOString()
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (Number.isNaN(parsed.getTime()))
      throw new Error('Driver ride read failed')
    return parsed.toISOString()
  }
  throw new Error('Driver ride read failed')
}

/** numeric comes back as text. The API always uses two decimal places. */
function toPrice(value: string | number): string {
  const parsed = transferPriceSchema.safeParse(typeof value === 'number' ? value.toFixed(2) : normalizePriceText(value))
  if (!parsed.success)
    throw new Error('Driver ride read failed')
  return parsed.data
}

function normalizePriceText(value: string): string {
  if (!/^\d+(?:\.\d+)?$/.test(value))
    return value
  const cents = Math.round(Number(value) * 100)
  const whole = Math.trunc(cents / 100)
  const fraction = String(cents % 100).padStart(2, '0')
  return `${whole}.${fraction}`
}
