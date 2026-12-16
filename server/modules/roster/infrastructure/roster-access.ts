import type { RosterDay, SetRosterResult } from '../../../../shared'
import { parseRosterDate, parseSetRoster } from '../../../../shared'
import { officeOnly, withOfficeWrite, withTenantFromSession } from '../../tenancy'
import { loadRosterDay, setRosterVehicle } from './roster'

/**
 * This Tenant's roster for one calendar date. The date is parsed first, so a
 * bad query never opens a session. A driver is 403. Another Tenant sees none.
 */
export async function listRosterDay(headers: Headers, rawDate: unknown): Promise<RosterDay> {
  const rosterDate = parseRosterDate(rawDate)
  return withTenantFromSession(headers, async ({ actor, transaction }) => {
    // The day's list is an office screen. A driver does not edit it and does not read every row.
    officeOnly(actor)
    return { rosterDate, assignments: await loadRosterDay(transaction, rosterDate) }
  })
}

/**
 * Set or clear one Driver's Vehicle for one day. The body is parsed first.
 * The write and its audit entry commit together. A driver is 403.
 */
export async function setRosterDay(headers: Headers, raw: unknown): Promise<SetRosterResult> {
  return withOfficeWrite(headers, raw, parseSetRoster, async ({ actor, transaction }, input) => {
    officeOnly(actor)
    return { assignment: await setRosterVehicle(transaction, actor.userId, actor, input) }
  })
}
