import { sql } from 'drizzle-orm'
import { check, integer, text } from 'drizzle-orm/pg-core'
import { AIRPORT_WAIT_DEFAULT_MINUTES, ELSEWHERE_WAIT_DEFAULT_MINUTES, ISO_3166_1_ALPHA_2, OPERATIONAL_DAY_START_DEFAULT, OPERATIONAL_DAY_START_MAX, OPERATIONAL_DAY_START_MIN, RELOCATION_GAP_DEFAULT_MINUTES, TIME_ZONE_MAX_LENGTH, TRANSFER_DURATION_DEFAULT_MINUTES, WAIT_MINUTES_MAX, WAIT_MINUTES_MIN } from '../shared'
import { tenantTable } from './tenant-table'

export { auditAction, auditEntry } from './audit-entry'
export { account, invitation, member, organization, session, user, verification } from './auth-schema'
export { clientBillingDetails } from './client-billing-details'
export { clientContactPersons } from './client-contact-persons'
export { clientNotes } from './client-notes'
export { clients } from './clients'
export { drivers } from './drivers'
export { invoices, invoicingCreateGate } from './invoices'
export { invoicingSettings } from './invoicing-settings'
export { locations } from './locations'
export { mailOutbox } from './mail-outbox'
export { operatingAreas } from './operating-area'
export { partners } from './partners'
export { priceRows, priceZoneMembership, priceZones, vehicleClasses } from './price-list'
export { rideAlerts } from './ride-alert'
export { roster } from './roster'
export { tenantInvitation } from './tenant-invitation'
export { tenantMember } from './tenant-member'
export { rides, transfers } from './transfers'
export { unavailabilityWindows } from './unavailability-windows'
export { vehicles } from './vehicles'

/**
 * One row per Tenant.
 * `default_locale` is the Tenant default; a user's own locale lives on the auth user.
 * The waits are read when a No-show is attempted. They are not copied onto a Ride.
 * `time_zone` is the IANA zone used to display instants.
 * `operational_day_start_hour` is the local hour that starts the operational day.
 * `transfer_duration_minutes` is how long a Ride occupies its Driver and Vehicle.
 * `relocation_gap_minutes` is the gap that warns, and does not block.
 * `country_code` is the Tenant's ISO country, or null when none is set (ADR-0063).
 * FORCE RLS is already on this table (0000). The policy is the row, so the new columns are covered.
 */

const countries = sql.raw(ISO_3166_1_ALPHA_2.map(code => `'${code}'`).join(', '))

const waitMin = sql.raw(String(WAIT_MINUTES_MIN))
const waitMax = sql.raw(String(WAIT_MINUTES_MAX))
const timeZoneMax = sql.raw(String(TIME_ZONE_MAX_LENGTH))
const operationalDayStartMin = sql.raw(String(OPERATIONAL_DAY_START_MIN))
const operationalDayStartMax = sql.raw(String(OPERATIONAL_DAY_START_MAX))

export const tenantSettings = tenantTable('tenant_settings', {
  defaultLocale: text('default_locale').notNull(),
  timeZone: text('time_zone').notNull(),
  airportWaitMinutes: integer('airport_wait_minutes').notNull().default(AIRPORT_WAIT_DEFAULT_MINUTES),
  elsewhereWaitMinutes: integer('elsewhere_wait_minutes').notNull().default(ELSEWHERE_WAIT_DEFAULT_MINUTES),
  operationalDayStartHour: integer('operational_day_start_hour').notNull().default(OPERATIONAL_DAY_START_DEFAULT),
  transferDurationMinutes: integer('transfer_duration_minutes').notNull().default(TRANSFER_DURATION_DEFAULT_MINUTES),
  relocationGapMinutes: integer('relocation_gap_minutes').notNull().default(RELOCATION_GAP_DEFAULT_MINUTES),
  // Null until the platform owner sets a country. Existing rows stay null.
  countryCode: text('country_code'),
}, table => [
  check(
    'tenant_settings_default_locale',
    sql`${table.defaultLocale} in ('hr', 'en')`,
  ),
  check(
    'tenant_settings_airport_wait_minutes',
    sql`${table.airportWaitMinutes} between ${waitMin} and ${waitMax}`,
  ),
  check(
    'tenant_settings_elsewhere_wait_minutes',
    sql`${table.elsewhereWaitMinutes} between ${waitMin} and ${waitMax}`,
  ),
  check(
    'tenant_settings_time_zone',
    sql`length(${table.timeZone}) between 1 and ${timeZoneMax}`,
  ),
  check(
    'tenant_settings_operational_day_start_hour',
    sql`${table.operationalDayStartHour} between ${operationalDayStartMin} and ${operationalDayStartMax}`,
  ),
  check(
    'tenant_settings_transfer_duration_minutes',
    sql`${table.transferDurationMinutes} between ${waitMin} and ${waitMax}`,
  ),
  check(
    'tenant_settings_relocation_gap_minutes',
    sql`${table.relocationGapMinutes} between ${waitMin} and ${waitMax}`,
  ),
  check(
    'tenant_settings_country_code',
    sql`${table.countryCode} is null or ${table.countryCode} in (${countries})`,
  ),
])
