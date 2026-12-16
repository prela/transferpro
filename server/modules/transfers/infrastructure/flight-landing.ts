import type { FlightArrival, RideState } from '../../../../shared'
import type { AppEnv, Logger, TenantTransaction } from '../../../core/index'
import type { Mailer, RoleActor } from '../../tenancy'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { addCalendarDays, calendarDateInTimeZone, chooseFlightArrival, FLIGHT_ASK_LEAD_MS, FLIGHT_MATCH_WINDOW_MS, flightDesignator, landingTimeInFuture, parseFlightArrivals, rememberWillNotArrive, rideStateSchema, storeExpectedArrival } from '../../../../shared'
import { hideDatabaseError, nodeEnv } from '../../../core/index'
import { requireRole } from '../../tenancy'
import { createArrivalsPageStatus } from './arrivals-page'

/**
 * One request. After this the cycle result is unreadable and the jobs
 * store nothing. The page may still answer later; that answer is ignored.
 */
const FLIGHT_STATUS_FETCH_MS = 10_000

/**
 * Wall clock of a day-addressed source. A Ride is asked across midnight
 * in this zone, not UTC. ADR-0070.
 */
const FLIGHT_STATUS_ZONE = 'Europe/Zagreb'

const flightStatusUnreadable = Symbol('flight-status-unreadable')

/**
 * The only way Transfers learn a live status.
 * `coveredAirports` is the IATA codes this source can answer. Empty means
 * no Ride is asked, which is how `none` stops tracking without a request.
 * A query names the airport. When `oneAddressPerDay` is set, each calendar
 * day is its own address and the cycle asks yesterday, today, and tomorrow
 * in Europe/Zagreb, never a fourth day.
 * `fetch` never throws. A value that is not a list of arrivals is unreadable.
 * The cycle applies one 10-second limit to every day it asks, and aborts
 * the signal when that limit runs out. It does not call this inside a
 * database transaction.
 */
export interface FlightStatusPort {
  readonly coveredAirports: readonly string[]
  readonly oneAddressPerDay: boolean
  fetch: (query: {
    readonly airport: string
    readonly day?: string
  }, signal?: AbortSignal) => Promise<unknown>
}

/**
 * What one cycle fetched, kept for the jobs of that cycle instant.
 * `readable` is false when the fetch timed out or the payload was not a list.
 */
export interface FlightStatusCycle {
  readonly at: Date
  readonly readable: boolean
  readonly arrivals: readonly FlightArrival[]
}

const finished: readonly RideState[] = ['done', 'no-show', 'cancelled']

interface TrackedRide {
  readonly rideId: string
  readonly transferId: string
  readonly state: RideState
  readonly driverId: string | null
  readonly pickupAt: Date
  readonly flightNumber: string | null
  readonly airportMark: boolean
  readonly iata: string | null
  readonly landingAt: Date | null
  readonly expectedArrival: Date | null
  readonly expectedArrivalBasis: Date | null
  readonly willNotArrive: boolean
  readonly willNotArriveHanded: boolean
  readonly timeZone: string
}

const trackedRowSchema = z.object({
  rideId: z.uuid(),
  transferId: z.uuid(),
  state: rideStateSchema,
  driverId: z.uuid().nullable(),
  pickupAt: z.unknown(),
  flightNumber: z.string().nullable(),
  airportMark: z.boolean(),
  iata: z.string().nullable(),
  landingAt: z.unknown().nullable(),
  expectedArrival: z.unknown().nullable(),
  expectedArrivalBasis: z.unknown().nullable(),
  willNotArrive: z.boolean(),
  willNotArriveHanded: z.boolean(),
  timeZone: z.string().min(1),
})

const recordRowSchema = z.object({
  rows: z.array(z.object({
    transferId: z.uuid(),
    state: rideStateSchema,
    landingAt: z.unknown().nullable(),
  })),
})

export class LandingTimeInFutureError extends Error {
  constructor() {
    super('Landing time is still in the future.')
    this.name = 'LandingTimeInFutureError'
  }
}

export class LandingTimeClosedError extends Error {
  constructor() {
    super('Landing time cannot change after the Ride is finished.')
    this.name = 'LandingTimeClosedError'
  }
}

function asInstant(value: unknown): Date | null {
  if (value === null || value === undefined)
    return null
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value
  if (typeof value === 'string') {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  return null
}

function toTracked(row: z.infer<typeof trackedRowSchema>): TrackedRide | null {
  const pickupAt = asInstant(row.pickupAt)
  if (pickupAt === null)
    return null
  return {
    rideId: row.rideId,
    transferId: row.transferId,
    state: row.state,
    driverId: row.driverId,
    pickupAt,
    flightNumber: row.flightNumber,
    airportMark: row.airportMark,
    iata: row.iata,
    landingAt: asInstant(row.landingAt),
    expectedArrival: asInstant(row.expectedArrival),
    expectedArrivalBasis: asInstant(row.expectedArrivalBasis),
    willNotArrive: row.willNotArrive,
    willNotArriveHanded: row.willNotArriveHanded,
    timeZone: row.timeZone,
  }
}

/**
 * Unfinished airport pickup, one designator, a covered IATA code, an empty
 * landing time, and a pickup inside the ask window. A row outside that set
 * is not asked. The guest name is not read. A designator already known not
 * to arrive here is not matched against the cycle result.
 * The covered-code check lives only here. The due-Tenant function bounds
 * the fetch from 12 hours before the pickup to 6 hours after it. Matching
 * still stops once the pickup is more than 6 hours in the past.
 */
function isTrackable(ride: TrackedRide, now: Date, coveredAirports: readonly string[]): boolean {
  // A handed-off Ride is not asked. Landing time stays on a Ride the office still runs.
  if (finished.includes(ride.state) || ride.state === 'handed_off')
    return false
  if (!ride.airportMark)
    return false
  // An uncovered code is the same as a missing code: the source of one airport
  // must not mark a flight to another as will not arrive here.
  if (ride.iata === null || !coveredAirports.includes(ride.iata))
    return false
  if (ride.landingAt !== null)
    return false
  if (flightDesignator(ride.flightNumber) === null)
    return false
  // Asked from 12 hours before the pickup. The edge is included.
  if (ride.pickupAt.getTime() > now.getTime() + FLIGHT_ASK_LEAD_MS)
    return false
  // Stops once the pickup is more than 6 hours in the past. Exactly 6 hours
  // is still asked. An arrival is matched only inside that window, so a later
  // ask cannot store a new one. ADR-0070.
  return now.getTime() - ride.pickupAt.getTime() <= FLIGHT_MATCH_WINDOW_MS
}

async function loadTracked(transaction: TenantTransaction): Promise<TrackedRide[]> {
  const selected = z.object({ rows: z.array(trackedRowSchema) }).parse(await hideDatabaseError(
    () => transaction.execute(sql`
      select
        r.id as "rideId",
        t.id as "transferId",
        r.state,
        r.driver_id as "driverId",
        t.pickup_at as "pickupAt",
        t.flight_number as "flightNumber",
        t.airport_mark as "airportMark",
        l.iata,
        t.landing_at as "landingAt",
        t.expected_arrival_at as "expectedArrival",
        t.expected_arrival_basis_at as "expectedArrivalBasis",
        t.flight_will_not_arrive as "willNotArrive",
        t.flight_will_not_arrive_handed as "willNotArriveHanded",
        s.time_zone as "timeZone"
      from app.rides as r
      join app.transfers as t
        on t.id = r.transfer_id and t.tenant_id = r.tenant_id
      join app.locations as l
        on l.id = t.start_location_id and l.tenant_id = t.tenant_id
      join app.tenant_settings as s
        on s.tenant_id = r.tenant_id
    `),
    'Flight landing read failed',
  ))
  return selected.rows.flatMap((row) => {
    const tracked = toTracked(row)
    return tracked === null ? [] : [tracked]
  })
}

/**
 * Write the actual time only while the column is still empty, so a time a
 * person stored in the same moment is left in place. The Ride state is not
 * in this statement.
 */
async function writeLanding(
  transaction: TenantTransaction,
  transferId: string,
  landedAt: Date,
): Promise<boolean> {
  const written = z.object({
    rows: z.array(z.object({ id: z.uuid() })),
  }).parse(await hideDatabaseError(
    () => transaction.execute(sql`
      update app.transfers
      set landing_at = ${landedAt.toISOString()}
      where id = ${transferId}
        and landing_at is null
      returning id
    `),
    'Flight landing write failed',
  ))
  return written.rows.length === 1
}

/**
 * The current estimate and the basis it is measured against. The Ride
 * state is not in this statement, so an accepted Ride stays accepted.
 */
async function writeExpectedArrival(
  transaction: TenantTransaction,
  transferId: string,
  expectedArrival: Date,
  basis: Date,
): Promise<void> {
  await hideDatabaseError(
    () => transaction.execute(sql`
      update app.transfers
      set expected_arrival_at = ${expectedArrival.toISOString()},
          expected_arrival_basis_at = ${basis.toISOString()}
      where id = ${transferId}
    `),
    'Expected arrival write failed',
  )
}

/**
 * Clears the estimate. Does not write `landing_at`, so a time a person
 * already stored stays. The Ride state is not in this statement, and neither
 * is the No-show clock or the unclosed mark.
 */
async function writeWillNotArrive(
  transaction: TenantTransaction,
  transferId: string,
  handed: boolean,
): Promise<void> {
  await hideDatabaseError(
    () => transaction.execute(sql`
      update app.transfers
      set expected_arrival_at = null,
          expected_arrival_basis_at = null,
          flight_will_not_arrive = true,
          flight_will_not_arrive_handed = ${handed}
      where id = ${transferId}
    `),
    'Flight will-not-arrive write failed',
  )
}

async function tellWillNotArrive(
  ask: FlightLandingAsk,
  ride: TrackedRide,
): Promise<void> {
  const update = rememberWillNotArrive(
    { observed: ride.willNotArrive, handed: ride.willNotArriveHanded },
    ride.driverId !== null,
  )
  const changed = !ride.willNotArrive || ride.willNotArriveHanded !== update.handed
  if (changed)
    await writeWillNotArrive(ask.transaction, ride.transferId, update.handed)
  if (update.hand && ride.driverId !== null) {
    await ask.notices.notifyFlightWillNotArrive({
      rideId: ride.rideId,
      driverId: ride.driverId,
    })
    ask.log.info({ rideId: ride.rideId, outcome: 'will-not-arrive' }, 'flight landing ask')
    return
  }
  if (!ride.willNotArrive)
    ask.log.info({ rideId: ride.rideId, outcome: 'will-not-arrive-stored' }, 'flight landing ask')
}

export interface FlightLandingAsk {
  readonly transaction: TenantTransaction
  /** The result kept for this cycle. `at` is the instant the job is judged against. */
  readonly cycle: FlightStatusCycle
  /** Codes the source covers. An empty list asks no Ride. */
  readonly coveredAirports: readonly string[]
  readonly notices: Pick<Mailer, 'notifyArrivalMoved' | 'notifyFlightWillNotArrive'>
  readonly log: Logger
}

/**
 * A row answers a Ride only when one listed designator is that Ride's,
 * after the same normalisation. A row that lists none answers no Ride,
 * so one shared cycle result cannot land the wrong flight.
 */
function forDesignator(arrivals: readonly FlightArrival[], designator: string): FlightArrival[] {
  return arrivals.filter(arrival =>
    (arrival.designators ?? []).some(value => flightDesignator(value) === designator),
  )
}

/**
 * One ask for the Tenant already on the transaction. The tenant id comes
 * from that session, never from a request. Matching stays here; the job
 * only calls this.
 */
export async function refreshFlightLandings(ask: FlightLandingAsk): Promise<void> {
  const rides = await loadTracked(ask.transaction)
  for (const ride of rides) {
    if (!isTrackable(ride, ask.cycle.at, ask.coveredAirports))
      continue
    if (ride.willNotArrive) {
      // The fact is already stored. Later asks do not read the cycle result.
      await tellWillNotArrive(ask, ride)
      continue
    }
    const designator = flightDesignator(ride.flightNumber)
    const iata = ride.iata
    if (designator === null || iata === null)
      continue
    if (!ask.cycle.readable) {
      // The payload can carry a flight number. The line does not.
      ask.log.info({ rideId: ride.rideId, outcome: 'status-unreadable' }, 'flight landing ask')
      continue
    }
    const arrivals = forDesignator(ask.cycle.arrivals, designator)
    if (arrivals.length === 0) {
      ask.log.info({ rideId: ride.rideId, outcome: 'status-empty' }, 'flight landing ask')
      continue
    }
    const choice = chooseFlightArrival(arrivals, ride.pickupAt, iata)
    if (choice.kind === 'will-not-arrive') {
      await tellWillNotArrive(ask, ride)
      continue
    }
    const reported = choice.kind === 'expected' || choice.kind === 'landed'
      ? choice.expectedArrival
      : null
    if (reported !== null) {
      const update = storeExpectedArrival(
        { expectedArrival: ride.expectedArrival, basis: ride.expectedArrivalBasis },
        reported,
        ride.driverId !== null,
      )
      await writeExpectedArrival(ask.transaction, ride.transferId, update.expectedArrival, update.basis)
      if (update.moved !== null && ride.driverId !== null) {
        await ask.notices.notifyArrivalMoved({
          rideId: ride.rideId,
          driverId: ride.driverId,
          previous: update.moved.previous.toISOString(),
          next: update.moved.next.toISOString(),
        })
        ask.log.info({ rideId: ride.rideId, outcome: 'arrival-moved' }, 'flight landing ask')
      }
      else {
        ask.log.info({ rideId: ride.rideId, outcome: 'arrival-stored' }, 'flight landing ask')
      }
    }
    if (choice.kind !== 'landed') {
      if (reported === null)
        ask.log.info({ rideId: ride.rideId, outcome: 'landing-unchanged' }, 'flight landing ask')
      continue
    }
    if (landingTimeInFuture(choice.landedAt, ask.cycle.at)) {
      ask.log.info({ rideId: ride.rideId, outcome: 'landing-in-future' }, 'flight landing ask')
      continue
    }
    const stored = await writeLanding(ask.transaction, ride.transferId, choice.landedAt)
    if (!stored) {
      ask.log.info({ rideId: ride.rideId, outcome: 'landing-unchanged' }, 'flight landing ask')
      continue
    }
    // The Transfer id, the landing time written, and the cycle instant.
    // The Tenant id comes from the log context, not this payload.
    // Carrying the two instants is the ADR-0070 exception so a No-show
    // dispute can be traced to what the source wrote. No guest data,
    // flight number, airport code, or page address.
    ask.log.info({
      rideId: ride.rideId,
      transferId: ride.transferId,
      landingAt: choice.landedAt.toISOString(),
      cycleAt: ask.cycle.at.toISOString(),
      outcome: 'landing-stored',
    }, 'flight landing ask')
  }
}

/**
 * Yesterday, today, and tomorrow in Europe/Zagreb. Never a fourth day.
 * A Ride is asked from 12 hours before its pickup until 6 hours after,
 * so no other day can hold an arrival within the match window.
 */
function daysInZagreb(now: Date): readonly string[] {
  const today = calendarDateInTimeZone(FLIGHT_STATUS_ZONE, now)
  return [addCalendarDays(today, -1), today, addCalendarDays(today, 1)].slice(0, 3)
}

/**
 * Wait on one query until it settles or the cycle's signal aborts.
 * A rejection is unreadable too: the adapter is not supposed to throw,
 * and the message might carry an address. The catch is attached before
 * the race, so a late failure is not unhandled.
 */
async function fetchWithinLimit(
  work: (signal: AbortSignal) => Promise<unknown>,
  signal: AbortSignal,
): Promise<unknown | typeof flightStatusUnreadable> {
  if (signal.aborted)
    return flightStatusUnreadable
  return new Promise((resolve) => {
    const finish = (value: unknown) => resolve(value)
    const onAbort = () => finish(flightStatusUnreadable)
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve()
      .then(() => work(signal))
      .then(finish, () => finish(flightStatusUnreadable))
      .finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/**
 * One query per covered airport, outside every database transaction.
 * The query names one airport, so each covered code is its own request.
 * Several Tenants share those queries. The cycle does not ask once per
 * Tenant or per Ride. An adapter that covers nothing is not called.
 * A day-addressed source is asked for yesterday, today, and tomorrow for
 * each covered airport, and never a fourth day. One unreadable query makes
 * the whole cycle unreadable, so a missing day is not stored as an empty airport.
 */
export async function fetchFlightStatusCycle(status: FlightStatusPort, now: Date): Promise<FlightStatusCycle> {
  if (status.coveredAirports.length === 0)
    return { at: now, readable: true, arrivals: [] }
  const days = status.oneAddressPerDay ? daysInZagreb(now) : [undefined]
  // One budget for every day of this cycle. A later day does not get a fresh 10 seconds.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FLIGHT_STATUS_FETCH_MS)
  try {
    const arrivals: FlightArrival[] = []
    for (const airport of status.coveredAirports) {
      for (const day of days) {
        if (controller.signal.aborted)
          return { at: now, readable: false, arrivals: [] }
        const query = day === undefined ? { airport } : { airport, day }
        const payload = await fetchWithinLimit(signal => status.fetch(query, signal), controller.signal)
        if (payload === flightStatusUnreadable)
          return { at: now, readable: false, arrivals: [] }
        const parsed = parseFlightArrivals(payload)
        if (parsed === null)
          return { at: now, readable: false, arrivals: [] }
        arrivals.push(...parsed)
      }
    }
    return { at: now, readable: true, arrivals }
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * One tick. `tenantIds` are the Tenants the schedule found on their rows.
 * The fetch runs once before any Tenant session, and only when a Tenant is
 * due. Each session is opened by the caller. This function does not sleep,
 * and it does not invent a request id.
 */
export async function askFlightLandings(input: {
  readonly now: Date
  readonly tenantIds: readonly string[]
  readonly withTenant: (tenantId: string, run: (transaction: TenantTransaction) => Promise<void>) => Promise<void>
  readonly status: FlightStatusPort
  readonly notices: Pick<Mailer, 'notifyArrivalMoved' | 'notifyFlightWillNotArrive'>
  readonly log: Logger
}): Promise<void> {
  if (input.tenantIds.length === 0)
    return
  const cycle = await fetchFlightStatusCycle(input.status, input.now)
  for (const tenantId of input.tenantIds) {
    await input.withTenant(tenantId, async (transaction) => {
      await refreshFlightLandings({
        transaction,
        cycle,
        coveredAirports: input.status.coveredAirports,
        notices: input.notices,
        log: input.log,
      })
    })
  }
}

/**
 * A person records or clears the landing time. A future instant is refused
 * and the stored value stays. The screen, the roles, and the audit are
 * `recordRideLanding`. Finished Rides are refused so a closed Ride cannot
 * gain a time here.
 * A missing Ride uses the same fixed read failure. The Ride state is not updated.
 */
export async function recordLandingTime(
  transaction: TenantTransaction,
  actor: RoleActor,
  rideId: string,
  landingAt: Date | null,
  now: Date,
): Promise<void> {
  // A Driver, a Dispatcher, and an Admin record a landing. Any other role is refused before the read (ADR-0050).
  requireRole(actor, ['admin', 'dispatcher', 'driver'])
  if (landingAt !== null && landingTimeInFuture(landingAt, now))
    throw new LandingTimeInFutureError()

  const selected = recordRowSchema.parse(await hideDatabaseError(
    () => transaction.execute(sql`
      select
        t.id as "transferId",
        r.state,
        t.landing_at as "landingAt"
      from app.rides as r
      join app.transfers as t
        on t.id = r.transfer_id and t.tenant_id = r.tenant_id
      where r.id = ${rideId}
    `),
    'Landing time read failed',
  ))
  const row = selected.rows[0]
  if (!row)
    throw new Error('Landing time read failed')
  // handed_off is unfinished, and landing time is still refused: the office no longer runs it.
  if (finished.includes(row.state) || row.state === 'handed_off')
    throw new LandingTimeClosedError()

  const stored = landingAt === null ? null : landingAt.toISOString()
  await hideDatabaseError(
    () => transaction.execute(sql`
      update app.transfers
      set landing_at = ${stored}
      where id = ${row.transferId}
    `),
    'Landing time write failed',
  )
}

/** No source. Covers no airport, so the cycle does not ask. */
export const noFlightStatusVendor: FlightStatusPort = {
  coveredAirports: [],
  oneAddressPerDay: false,
  async fetch() {
    return []
  },
}

/**
 * What `NODE_ENV=test` always gets, whatever `FLIGHT_STATUS` says.
 * It never calls the network. CI and E2E stay off a real page.
 */
export const fakeFlightStatus: FlightStatusPort = {
  coveredAirports: [],
  oneAddressPerDay: false,
  async fetch() {
    return []
  },
}

/**
 * Test always gets the fake, so CI and E2E never reach a real page.
 * Outside test, `none` covers no airport. `arrivals-page` is the public
 * page adapter. Boot has already required its airport and address.
 */
export function flightStatusForApp(env: Pick<AppEnv, 'FLIGHT_STATUS'> & Partial<Pick<AppEnv, 'FLIGHT_STATUS_AIRPORT' | 'FLIGHT_STATUS_PAGE_URL'>>): FlightStatusPort {
  if (nodeEnv() === 'test')
    return fakeFlightStatus
  if (env.FLIGHT_STATUS === 'arrivals-page') {
    if (!env.FLIGHT_STATUS_AIRPORT || !env.FLIGHT_STATUS_PAGE_URL)
      throw new Error('FLIGHT_STATUS_AIRPORT and FLIGHT_STATUS_PAGE_URL are required.')
    return createArrivalsPageStatus({
      airport: env.FLIGHT_STATUS_AIRPORT,
      pageUrl: env.FLIGHT_STATUS_PAGE_URL,
    })
  }
  return noFlightStatusVendor
}
