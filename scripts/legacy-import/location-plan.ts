import type { LocationKind } from '../../shared/index'
import type { LocationPlan, PlannedLocation, SourceMapping, StagingTarget, TransportRequest } from './ports'
import type { ReportLine } from './report'
import { z } from 'zod'
import { locationAddressError, locationKindError, locationNameError, parseCreateLocation } from '../../shared/index'
import { normaliseLegacyText } from './normalise'
import { parseReportLine } from './report'

/**
 * The Location half of the check-mode plan (ADR-0066). Pure: the same
 * resolved set, the same map, and the same catalogue always produce the
 * same creates and the same findings. Nothing here reads a port.
 *
 * A Location's source key is the normalised name, a newline, and the
 * normalised address. Normalisation turns every newline into a space, so
 * the two halves cannot run together. The key is a name and an address.
 * It is compared with the map and never copied onto a report line.
 *
 * Identity is the normalised name and address (ADR-0066). The kind is not
 * part of it: a hotel and an address with the same text are one place, and
 * the script does not change the kind the office already stored.
 */

const transferproId = z.uuid()

/**
 * A Location the Tenant holds. This is the office list, not the legacy
 * catalogue. Archived rows are included.
 */
export interface HeldLocation {
  readonly id: string
  readonly name: string
  readonly kind: LocationKind
  readonly address: string | null
  readonly iata: string | null
  readonly archivedAt: string | null
}

export interface LocationCheckPlan {
  readonly lines: readonly ReportLine[]
  /** Empty when `lines` contains a stop. Import sends these and no others. */
  readonly plannedWrites: readonly TransportRequest[]
}

/**
 * A non-empty map that names another Tenant or another server.
 * An empty map does not name a target. A map with no target recorded does
 * not name one either. The server address is compared as written: a
 * different spelling is a different server, and a rehearsal map must not
 * be read as production.
 */
export function stagingTargetStop(input: {
  readonly map: readonly SourceMapping[]
  readonly target: StagingTarget | null
  /** The Tenant and the server this run was started for. */
  readonly run: StagingTarget
}): ReportLine | undefined {
  if (input.map.length === 0 || input.target === null)
    return undefined
  if (input.target.tenantId === input.run.tenantId && input.target.server === input.run.server)
    return undefined
  return parseReportLine({ class: 'stop', reason: 'staging-other-target', record: 'tenant' })
}

/**
 * Compare the resolved Locations with the Tenant's list and the map.
 * Archived rows count: a mapped id the office has archived is still held,
 * and an identical archived Location is adopted rather than created again.
 * The airport is the exception: an archived airport is a stop, and a
 * missing code is a stop. A live airport with the same code is found.
 * When several rows are identical, the one that is not archived is the one
 * named, so the live card is the one the import keeps.
 */
export function planLocations(input: {
  readonly tenantId: string
  readonly plan: LocationPlan
  readonly map: readonly SourceMapping[]
  readonly locations: readonly HeldLocation[]
}): LocationCheckPlan {
  const lines: ReportLine[] = []
  const pending: TransportRequest[] = []
  const seenMissing = new Set<string>()
  const airport = airportStop(input.plan, input.locations)
  if (airport !== undefined)
    lines.push(airport)

  const plannedKeys = new Set(input.plan.locations.map(location => locationSourceKey(location.name, location.address)))

  for (const planned of input.plan.locations) {
    const checked = checkedBody(planned)
    const key = locationSourceKey(planned.name, planned.address)
    // Every row for this key. A later row whose id the Tenant does not
    // hold is still a stop; the first row must not hide it.
    const mapped = input.map.filter(entry => entry.record === 'location' && entry.sourceKey === key)
    if (!checked.ok)
      lines.push(...checked.lines)
    if (mapped.length > 0) {
      // A record over a limit is a stop even when the map already names it.
      // Skipping it would hide the limit.
      for (const entry of mapped) {
        if (!holds(input.locations, entry.transferproId))
          pushMissing(lines, seenMissing, entry.transferproId)
      }
      continue
    }
    if (!checked.ok)
      continue
    const identical = input.locations.filter(location => samePlace(location, planned))
    const conflicts = input.locations.filter(location => sameName(location, planned) && !samePlace(location, planned))
    if (conflicts.length > 0) {
      for (const location of conflicts)
        lines.push(idLine('stop', 'name-conflict', location.id))
      continue
    }
    const adopted = preferLive(identical)
    if (adopted !== undefined) {
      lines.push(idLine('report', 'record-adopted', adopted.id))
      continue
    }
    pending.push({
      method: 'POST',
      path: '/api/locations',
      body: checked.body,
      expectedTenantId: input.tenantId,
    })
  }

  for (const entry of input.map) {
    if (entry.record !== 'location' || plannedKeys.has(entry.sourceKey))
      continue
    if (!holds(input.locations, entry.transferproId))
      pushMissing(lines, seenMissing, entry.transferproId)
  }

  const stopped = lines.some(line => line.class === 'stop')
  return { lines, plannedWrites: stopped ? [] : pending }
}

/**
 * The map key for a Location. The import writes this same key, so a later
 * run recognises a record the previous run created. The two halves are
 * normalised, and normalisation removes newlines, so they cannot merge.
 */
export function locationSourceKey(name: string, address: string | null): string {
  return `${normaliseLegacyText(name)}\n${normaliseLegacyText(address ?? '')}`
}

/**
 * Fail closed (ADR-0066). A missing or blank code cannot name the
 * airport, so the import stops instead of skipping the lookup.
 * An archived Location of kind airport is its own stop: the office
 * restores that card or enters the airport again. Any other Location
 * with the same code is still found, including a live airport when an
 * archived one is also on the list. The line carries no code and no name.
 */
function airportStop(plan: LocationPlan, locations: readonly HeldLocation[]): ReportLine | undefined {
  const code = plan.airportIata?.trim().toUpperCase() ?? ''
  if (code === '')
    return airportLine('airport-not-found')
  const matches = locations.filter(location => location.iata !== null && location.iata.toUpperCase() === code)
  // An archived airport is not the card the import maps onto.
  const found = matches.some(location => !(location.kind === 'airport' && location.archivedAt !== null))
  if (found)
    return undefined
  if (matches.some(location => location.kind === 'airport'))
    return airportLine('airport-archived')
  return airportLine('airport-not-found')
}

function airportLine(reason: 'airport-not-found' | 'airport-archived'): ReportLine {
  return parseReportLine({ class: 'stop', reason, record: 'location' })
}

function holds(locations: readonly HeldLocation[], id: string): boolean {
  return locations.some(location => location.id === id)
}

function sameName(location: HeldLocation, planned: PlannedLocation): boolean {
  return normaliseLegacyText(location.name) === normaliseLegacyText(planned.name)
}

/**
 * The import's identity (ADR-0066). Kind is not part of it. The lost-answer
 * lookup and the check use this same comparison.
 */
export function sameNormalisedPlace(
  location: { readonly name: string, readonly address: string | null },
  planned: { readonly name: string, readonly address: string | null },
): boolean {
  return normaliseLegacyText(location.name) === normaliseLegacyText(planned.name)
    && normaliseLegacyText(location.address ?? '') === normaliseLegacyText(planned.address ?? '')
}

function samePlace(location: HeldLocation, planned: PlannedLocation): boolean {
  return sameNormalisedPlace(location, planned)
}

/** The live card wins. An archived card is still adopted when it is the only one. */
function preferLive(locations: readonly HeldLocation[]): HeldLocation | undefined {
  return locations.find(location => location.archivedAt === null) ?? locations[0]
}

function checkedBody(planned: PlannedLocation):
  | { readonly ok: true, readonly body: { readonly name: string, readonly kind: 'hotel' | 'address', readonly address: string | null } }
  | { readonly ok: false, readonly lines: readonly ReportLine[] } {
  const lines: ReportLine[] = []
  const nameError = locationNameError(planned.name)
  if (nameError === 'empty')
    lines.push(routeLimit('name', 'missing'))
  else if (nameError === 'too-long')
    lines.push(routeLimit('name', 'too-long'))
  if (locationKindError(planned.kind) !== null)
    lines.push(routeLimit('kind', 'invalid'))
  if (planned.address !== null && locationAddressError(planned.address) !== null)
    lines.push(routeLimit('address', 'too-long'))
  if (lines.length > 0)
    return { ok: false, lines }
  // The route's own parser. The helpers above name the field; this call
  // is the schema. It accepts the body whole or throws, and nothing here
  // shortens a value to fit.
  const created = parseCreateLocation({
    name: planned.name,
    kind: planned.kind,
    address: planned.address,
  })
  return {
    ok: true,
    body: { name: created.name, kind: planned.kind, address: created.address },
  }
}

function routeLimit(field: 'name' | 'kind' | 'address', fault: 'missing' | 'too-long' | 'invalid'): ReportLine {
  return parseReportLine({ class: 'stop', reason: 'route-limit', record: 'location', field, fault })
}

function idLine(kind: 'stop' | 'report', reason: 'name-conflict' | 'mapped-record-missing' | 'record-adopted', id: string): ReportLine {
  const parsed = transferproId.safeParse(id)
  return parseReportLine({
    class: kind,
    reason,
    record: 'location',
    ...(parsed.success ? { transferproId: parsed.data } : {}),
  })
}

function pushMissing(lines: ReportLine[], seen: Set<string>, id: string): void {
  if (seen.has(id))
    return
  seen.add(id)
  lines.push(idLine('stop', 'mapped-record-missing', id))
}
