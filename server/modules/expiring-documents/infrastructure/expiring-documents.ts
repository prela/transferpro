import type { ExpiringDocumentList } from '../../../../shared'
import { calendarDateInTimeZone, selectExpiringDocuments } from '../../../../shared'
import { loadDriverLicencesForPhone, loadDrivers } from '../../drivers'
import { loadTenantSettings, withTenantFromSession } from '../../tenancy'
import { loadVehicles } from '../../vehicles'

/**
 * Documents that are expired or due within 30 calendar days.
 * The day is today in the Tenant time zone. Nothing is stored and nothing
 * is written: the dates already live on Drivers and Vehicles.
 * A driver is limited to the Driver linked to their account. That read
 * returns the name and the licence dates, and vehicle rows are not read.
 * An unlinked driver gets an empty list, not an error.
 */
export async function listExpiringDocuments(headers: Headers, now: Date = new Date()): Promise<ExpiringDocumentList> {
  return withTenantFromSession(headers, async ({ actor, transaction }) => {
    const settings = await loadTenantSettings(transaction, actor)
    const today = calendarDateInTimeZone(settings.timeZone, now)
    const drivers = actor.role === 'driver'
      ? await loadDriverLicencesForPhone(transaction, actor, actor.userId)
      : await loadDrivers(transaction, actor, false)
    const vehicles = actor.role === 'driver'
      ? []
      : await loadVehicles(transaction, actor, false)
    return {
      documents: selectExpiringDocuments({
        role: actor.role,
        userId: actor.userId,
        today,
        drivers,
        vehicles,
      }),
    }
  })
}
