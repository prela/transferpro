import type { RoleActor } from '../../tenancy'
import type { RideTimes } from '../domain/window'
import type { CapacityMinutesReader } from './ports'
import { officeOnly } from '../../tenancy'
import { endMoves, sameLanding, startMoves } from '../domain/window'

/**
 * Whether a Transfer correction moves the occupied window, comparing the
 * stored times with the times after the save (ADR-0029). Only a correction
 * that moves it is judged, and only that one is a capacity write.
 * A pickup change moves the start. A cleared landing can move the end.
 * The Tenant duration is read only when the end alone decides.
 */
export async function correctionMovesWindow(
  minutes: CapacityMinutesReader,
  actor: RoleActor,
  before: RideTimes,
  after: RideTimes,
): Promise<boolean> {
  // Whether the window moves reads the Tenant duration. The caller is not the check (ADR-0050).
  officeOnly(actor)
  if (startMoves(before, after))
    return true
  if (sameLanding(before, after))
    return false
  const { transferDurationMinutes } = await minutes()
  return endMoves(before, after, transferDurationMinutes)
}
