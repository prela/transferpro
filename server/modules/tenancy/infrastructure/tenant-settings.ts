import type { AuditFact, DisplayLocale, TenantSettings, TenantSettingsPatch } from '../../../../shared'
import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from './require-role'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ianaTimeZoneSchema, operationalDayStartHourSchema, storedTimeZoneSchema, waitMinutesSchema } from '../../../../shared'
import { appendAuditEntry } from '../../audit'
import { adminOnly, officeOnly, requireRole } from './require-role'

const settingsRows = z.object({
  rows: z.array(z.object({
    airport_wait_minutes: z.number().int(),
    elsewhere_wait_minutes: z.number().int(),
    time_zone: z.string(),
    operational_day_start_hour: z.number().int(),
    transfer_duration_minutes: z.number().int(),
    relocation_gap_minutes: z.number().int(),
  })),
})

/**
 * The session's Tenant has no settings row. The message has no ids.
 * Callers detect this by type, not by comparing `Error.message`.
 */
export class TenantSettingsMissingError extends Error {
  constructor() {
    super('Tenant settings are missing.')
    this.name = 'TenantSettingsMissingError'
  }
}

/**
 * The session's row. Every Tenant role may read the waits and the zone.
 * A role the session does not mint is refused before the query (ADR-0050).
 */
export async function loadTenantSettings(transaction: TenantTransaction, actor: RoleActor): Promise<TenantSettings> {
  requireRole(actor, ['admin', 'dispatcher', 'driver'])
  return readRow(transaction, false)
}

/**
 * Apply a patch and append one audit entry per field that changed, on this
 * transaction, so the row and the entries commit or roll back together.
 * A patch that matches the locked row does not update and does not append.
 * Admin only. A Dispatcher, a Driver, and any other role are refused
 * before the row is locked (ADR-0050).
 */
export async function changeTenantSettings(
  transaction: TenantTransaction,
  actor: RoleActor,
  actorUserId: string,
  patch: TenantSettingsPatch,
): Promise<TenantSettings> {
  adminOnly(actor)
  const current = await readRow(transaction, true)
  const facts = changedFacts(current, patch)
  if (facts.length === 0)
    return current

  // Waits are checked on every write. The zone is checked only when this
  // patch sets one, so a stored name that has left the runtime list does
  // not block a change to another field.
  const next: TenantSettings = {
    airportWaitMinutes: waitMinutesSchema.parse(patch.airportWaitMinutes ?? current.airportWaitMinutes),
    elsewhereWaitMinutes: waitMinutesSchema.parse(patch.elsewhereWaitMinutes ?? current.elsewhereWaitMinutes),
    timeZone: patch.timeZone === undefined ? current.timeZone : ianaTimeZoneSchema.parse(patch.timeZone),
    operationalDayStartHour: operationalDayStartHourSchema.parse(
      patch.operationalDayStartHour ?? current.operationalDayStartHour,
    ),
    transferDurationMinutes: waitMinutesSchema.parse(patch.transferDurationMinutes ?? current.transferDurationMinutes),
    relocationGapMinutes: waitMinutesSchema.parse(patch.relocationGapMinutes ?? current.relocationGapMinutes),
  }
  await transaction.execute(sql`
    update app.tenant_settings
    set airport_wait_minutes = ${next.airportWaitMinutes},
        elsewhere_wait_minutes = ${next.elsewhereWaitMinutes},
        time_zone = ${next.timeZone},
        operational_day_start_hour = ${next.operationalDayStartHour},
        transfer_duration_minutes = ${next.transferDurationMinutes},
        relocation_gap_minutes = ${next.relocationGapMinutes}
  `)
  for (const fact of facts)
    await appendAuditEntry(transaction, actor, { ...fact, actorUserId })
  return next
}

function changedFacts(current: TenantSettings, patch: TenantSettingsPatch): AuditFact[] {
  const facts: AuditFact[] = []
  if (patch.airportWaitMinutes !== undefined && patch.airportWaitMinutes !== current.airportWaitMinutes) {
    facts.push({
      action: 'settings.airport_wait_changed',
      subjectUserId: null,
      data: { from: current.airportWaitMinutes, to: patch.airportWaitMinutes },
    })
  }
  if (patch.elsewhereWaitMinutes !== undefined && patch.elsewhereWaitMinutes !== current.elsewhereWaitMinutes) {
    facts.push({
      action: 'settings.elsewhere_wait_changed',
      subjectUserId: null,
      data: { from: current.elsewhereWaitMinutes, to: patch.elsewhereWaitMinutes },
    })
  }
  if (patch.timeZone !== undefined && patch.timeZone !== current.timeZone) {
    facts.push({
      action: 'settings.time_zone_changed',
      subjectUserId: null,
      data: { from: current.timeZone, to: patch.timeZone },
    })
  }
  if (patch.operationalDayStartHour !== undefined && patch.operationalDayStartHour !== current.operationalDayStartHour) {
    facts.push({
      action: 'settings.operational_day_start_changed',
      subjectUserId: null,
      data: { from: current.operationalDayStartHour, to: patch.operationalDayStartHour },
    })
  }
  if (patch.transferDurationMinutes !== undefined && patch.transferDurationMinutes !== current.transferDurationMinutes) {
    facts.push({
      action: 'settings.transfer_duration_changed',
      subjectUserId: null,
      data: { from: current.transferDurationMinutes, to: patch.transferDurationMinutes },
    })
  }
  if (patch.relocationGapMinutes !== undefined && patch.relocationGapMinutes !== current.relocationGapMinutes) {
    facts.push({
      action: 'settings.relocation_gap_changed',
      subjectUserId: null,
      data: { from: current.relocationGapMinutes, to: patch.relocationGapMinutes },
    })
  }
  return facts
}

async function readRow(transaction: TenantTransaction, lock: boolean): Promise<TenantSettings> {
  const query = lock
    ? sql`
      select airport_wait_minutes, elsewhere_wait_minutes, time_zone, operational_day_start_hour,
             transfer_duration_minutes, relocation_gap_minutes
      from app.tenant_settings
      for update
    `
    : sql`
      select airport_wait_minutes, elsewhere_wait_minutes, time_zone, operational_day_start_hour,
             transfer_duration_minutes, relocation_gap_minutes
      from app.tenant_settings
    `
  const selected = settingsRows.parse(await transaction.execute(query))
  const row = selected.rows.length === 1 ? selected.rows[0] : undefined
  if (!row)
    throw new TenantSettingsMissingError()
  return {
    airportWaitMinutes: waitMinutesSchema.parse(row.airport_wait_minutes),
    elsewhereWaitMinutes: waitMinutesSchema.parse(row.elsewhere_wait_minutes),
    // Do not run the IANA check here. The name was valid when it was
    // stored; a later runtime list must not make the row unreadable.
    timeZone: storedTimeZoneSchema.parse(row.time_zone),
    operationalDayStartHour: operationalDayStartHourSchema.parse(row.operational_day_start_hour),
    transferDurationMinutes: waitMinutesSchema.parse(row.transfer_duration_minutes),
    relocationGapMinutes: waitMinutesSchema.parse(row.relocation_gap_minutes),
  }
}

const localeRows = z.object({
  rows: z.array(z.object({
    default_locale: z.enum(['hr', 'en']),
  })),
})

/**
 * The Tenant default locale. Address suggestions use this language, not the
 * signed-in user's locale, so the stored address matches the work order.
 */
export async function loadTenantDefaultLocale(transaction: TenantTransaction, actor: RoleActor): Promise<DisplayLocale> {
  // The Tenant's default language is office data. A Driver, and any other role, is refused before the query (ADR-0050).
  officeOnly(actor)
  const selected = localeRows.parse(await transaction.execute(sql`
    select default_locale from app.tenant_settings
  `))
  const row = selected.rows.length === 1 ? selected.rows[0] : undefined
  if (!row)
    throw new TenantSettingsMissingError()
  return row.default_locale
}
