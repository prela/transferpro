import type { RideState } from './transfer'

/**
 * More than 30 minutes. Exactly 30 stays quiet: the screen says the
 * arrival is not confirmed only once that instant is past (ADR-0070).
 */
const ARRIVAL_NOT_CONFIRMED_AFTER_MS = 30 * 60 * 1000

const UNFINISHED_RIDE: ReadonlySet<RideState> = new Set([
  'unassigned',
  'assigned',
  'accepted',
  'handed_off',
])

/**
 * A stored will-not-arrive fact is a Warning on a Ride that is not
 * finished. A done, no-show, or cancelled Ride keeps the fact and does
 * not show the Warning. The tier is never Urgent (ADR-0070).
 */
export function flightWillNotArriveWarning(state: RideState, flightWillNotArrive: boolean): boolean {
  return flightWillNotArrive && UNFINISHED_RIDE.has(state)
}

/**
 * Derived when the page is read. No column. A landing time, a missing
 * estimate, or an estimate that is not yet more than 30 minutes old
 * stays quiet.
 */
export function arrivalNotConfirmed(
  expectedArrival: Date | null,
  landingAt: Date | null,
  now: Date,
): boolean {
  if (expectedArrival === null || landingAt !== null)
    return false
  const elapsed = now.getTime() - expectedArrival.getTime()
  if (Number.isNaN(elapsed))
    return false
  return elapsed > ARRIVAL_NOT_CONFIRMED_AFTER_MS
}
