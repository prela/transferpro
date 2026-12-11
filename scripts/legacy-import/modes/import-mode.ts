import type { HeldLocation } from '../location-plan'
import type { LegacyImportMode, ModeResult } from '../mode'
import type { Part2, PlannedLocation, ProvenanceRecord, TransportResponse } from '../ports'
import type { ReportLine } from '../report'
import type { SignedCheck } from './check'
import { z } from 'zod'
import { officeLocationListSchema } from '../../../shared/index'
import { HttpTransportError } from '../http-transport'
import { locationSourceKey, sameNormalisedPlace } from '../location-plan'
import { normaliseLegacyText } from '../normalise'
import { LegacyImportInterrupted } from '../operator-error'
import { parseReportLine } from '../report'
import { withSignedCheck } from './check'

/**
 * Import mode (ADR-0066). The whole check runs in this process, on this
 * session, and a create is sent only when that check has no stop.
 * Each Location is created on its own. The map and part 1 are written
 * before the next create, so a crash loses at most the request in flight.
 *
 * A lost answer (the request never returned) is looked up before it is
 * sent again. Any other error stops: the report so far, then the sign-out
 * in the check, then the archive close in the operator command.
 * The closing look runs only after every create has succeeded.
 */

const LOCATIONS = '/api/locations?includeArchived=true'
const CREATE = '/api/locations'

const createdIdSchema = z.object({ id: z.uuid() })
const requestIdPattern = /^\w[\w.-]{0,127}$/

export const runImport: LegacyImportMode = input => withSignedCheck(input, checked => writeLocations(input.ports.staging, checked))

async function writeLocations(staging: {
  readPart1: () => Promise<readonly ProvenanceRecord[]>
  writePart1: (records: readonly ProvenanceRecord[]) => Promise<void>
  writePart2: (part2: Part2) => Promise<void>
}, checked: SignedCheck): Promise<ModeResult> {
  if (checked.plan.lines.some(line => line.class === 'stop')) {
    return { built: true, report: checked.plan.lines, plannedWrites: [] }
  }

  const importedOn = new Date().toISOString().slice(0, 10)
  let part2 = checked.part2
  let part1 = [...await staging.readPart1()]
  const knownIds = new Set(checked.locations.map(location => location.id))
  const lines: ReportLine[] = [...checked.plan.lines]

  for (const planned of part2.locationPlan.locations) {
    const key = locationSourceKey(planned.name, planned.address)
    const mapped = part2.map.find(entry => entry.record === 'location' && entry.sourceKey === key)
    if (mapped !== undefined) {
      const saved = await rememberOrStop(staging, { part2, part1, importedOn, tenantId: checked.tenantId, server: checked.server }, planned, mapped.transferproId, lines)
      if (!saved.ok)
        return saved.result
      part2 = saved.part2
      part1 = saved.part1
      knownIds.add(mapped.transferproId)
      continue
    }

    const adopted = adoptedId(checked, planned)
    if (adopted !== undefined) {
      const saved = await rememberOrStop(staging, { part2, part1, importedOn, tenantId: checked.tenantId, server: checked.server }, planned, adopted, lines)
      if (!saved.ok)
        return saved.result
      part2 = saved.part2
      part1 = saved.part1
      knownIds.add(adopted)
      continue
    }

    const created = await createLocation(checked, planned, knownIds)
    if (!created.ok) {
      // A stop midway does not take the closing look. What was written stays.
      return { built: true, report: [...lines, created.line], plannedWrites: [] }
    }
    const saved = await rememberOrStop(staging, { part2, part1, importedOn, tenantId: checked.tenantId, server: checked.server }, planned, created.id, lines)
    if (!saved.ok)
      return saved.result
    part2 = saved.part2
    part1 = saved.part1
    knownIds.add(created.id)
  }

  const closing = await closingLook(checked, part2)
  if (!closing.ok)
    return { built: true, report: [...lines, closing.line], plannedWrites: [] }
  return { built: true, report: [...lines, ...closing.lines], plannedWrites: [] }
}

interface RememberState {
  readonly part2: Part2
  readonly part1: ProvenanceRecord[]
  readonly importedOn: string
  readonly tenantId: string
  readonly server: string
}

/**
 * A failure while recording the id is a stop with the report so far.
 * The sign-out and the archive close still run, because the mode returns
 * instead of throwing. An interrupt is not turned into a report line.
 */
async function rememberOrStop(
  staging: {
    writePart1: (records: readonly ProvenanceRecord[]) => Promise<void>
    writePart2: (part2: Part2) => Promise<void>
  },
  state: RememberState,
  planned: PlannedLocation,
  transferproId: string,
  lines: readonly ReportLine[],
): Promise<
  | { readonly ok: true, readonly part2: Part2, readonly part1: ProvenanceRecord[] }
  | { readonly ok: false, readonly result: ModeResult }
> {
  try {
    const saved = await remember(staging, state, planned, transferproId)
    return { ok: true, part2: saved.part2, part1: saved.part1 }
  }
  catch (error) {
    if (error instanceof LegacyImportInterrupted)
      throw error
    return {
      ok: false,
      result: { built: true, report: [...lines, failureLine('request-failed', undefined, undefined)], plannedWrites: [] },
    }
  }
}

/**
 * Map first, then part 1. A crash between them still skips the create on
 * the next run, and that run fills part 1 if the id is missing there.
 * An id that is already in both is left untouched.
 */
async function remember(
  staging: {
    writePart1: (records: readonly ProvenanceRecord[]) => Promise<void>
    writePart2: (part2: Part2) => Promise<void>
  },
  state: RememberState,
  planned: PlannedLocation,
  transferproId: string,
): Promise<{ readonly part2: Part2, readonly part1: ProvenanceRecord[] }> {
  const key = locationSourceKey(planned.name, planned.address)
  let part2 = state.part2
  let part1 = state.part1
  const mapped = part2.map.some(entry => entry.record === 'location' && entry.sourceKey === key && entry.transferproId === transferproId)
  if (!mapped) {
    part2 = {
      ...part2,
      target: part2.target ?? { tenantId: state.tenantId, server: state.server },
      map: [...part2.map, { record: 'location', transferproId, sourceKey: key }],
    }
    await staging.writePart2(part2)
  }
  if (!part1.some(record => record.transferproId === transferproId)) {
    part1 = [...part1, {
      transferproId,
      record: 'location',
      priceZone: planned.priceZone,
      importedOn: state.importedOn,
    }]
    await staging.writePart1(part1)
  }
  return { part2, part1 }
}

function adoptedId(checked: SignedCheck, planned: PlannedLocation): string | undefined {
  for (const line of checked.plan.lines) {
    if (line.reason !== 'record-adopted' || line.transferproId === undefined)
      continue
    const held = checked.locations.find(location => location.id === line.transferproId)
    if (held !== undefined && samePlace(held, planned))
      return held.id
  }
  return undefined
}

async function createLocation(
  checked: SignedCheck,
  planned: PlannedLocation,
  knownIds: ReadonlySet<string>,
): Promise<{ readonly ok: true, readonly id: string } | { readonly ok: false, readonly line: ReportLine }> {
  const body = { name: planned.name, kind: planned.kind, address: planned.address }
  try {
    const response = await checked.send('POST', CREATE, body, checked.tenantId)
    const id = readCreatedId(response)
    if (id !== undefined)
      return { ok: true, id }
    // A status arrived. That is not a lost answer, so the run stops.
    return { ok: false, line: requestFailed(response, 'location') }
  }
  catch (error) {
    const stopped = lostOrStop(error)
    if (stopped !== 'lost')
      return stopped
  }

  // The answer was lost. Look before sending the create again.
  const looked = await findCreated(checked, planned, knownIds)
  if (looked.kind === 'stop')
    return { ok: false, line: looked.line }
  if (looked.kind === 'found')
    return { ok: true, id: looked.id }

  try {
    const response = await checked.send('POST', CREATE, body, checked.tenantId)
    const id = readCreatedId(response)
    if (id !== undefined)
      return { ok: true, id }
    return { ok: false, line: requestFailed(response, 'location') }
  }
  catch (error) {
    const stopped = lostOrStop(error)
    if (stopped !== 'lost')
      return stopped
  }

  const again = await findCreated(checked, planned, knownIds)
  if (again.kind === 'found')
    return { ok: true, id: again.id }
  if (again.kind === 'stop')
    return { ok: false, line: again.line }
  return { ok: false, line: failureLine('request-failed', undefined, undefined) }
}

type Lookup = { readonly kind: 'found', readonly id: string } | { readonly kind: 'absent' } | { readonly kind: 'stop', readonly line: ReportLine }

async function findCreated(checked: SignedCheck, planned: PlannedLocation, knownIds: ReadonlySet<string>): Promise<Lookup> {
  let response: TransportResponse
  try {
    response = await checked.send('GET', LOCATIONS)
  }
  catch (error) {
    if (error instanceof LegacyImportInterrupted)
      throw error
    if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long')
      return { kind: 'stop', line: failureLine('retry-after-too-long', error.status, error.requestId) }
    return { kind: 'stop', line: failureLine('request-failed', undefined, undefined) }
  }
  const held = readHeld(response)
  if (Array.isArray(held)) {
    const created = held.find(location => !knownIds.has(location.id) && samePlace(location, planned))
    if (created !== undefined)
      return { kind: 'found', id: created.id }
    return { kind: 'absent' }
  }
  return { kind: 'stop', line: held }
}

/**
 * After a complete run, a record that shares a normalised name with one
 * this import holds, and that this run did not create or adopt and the
 * map did not already name, is a report line. A stop skips this read.
 */
async function closingLook(
  checked: SignedCheck,
  part2: Part2,
): Promise<{ readonly ok: true, readonly lines: readonly ReportLine[] } | { readonly ok: false, readonly line: ReportLine }> {
  let response: TransportResponse
  try {
    response = await checked.send('GET', LOCATIONS)
  }
  catch (error) {
    if (error instanceof LegacyImportInterrupted)
      throw error
    if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long')
      return { ok: false, line: failureLine('retry-after-too-long', error.status, error.requestId) }
    return { ok: false, line: failureLine('request-failed', undefined, undefined) }
  }
  const held = readHeld(response)
  if (!Array.isArray(held))
    return { ok: false, line: held }

  const names = new Set(part2.locationPlan.locations.map(location => normaliseLegacyText(location.name)))
  // The map holds what this import created or adopted, including a previous
  // run. A hand-typed row with the same name is not in it.
  const excluded = new Set(part2.map.filter(entry => entry.record === 'location').map(entry => entry.transferproId))
  const lines: ReportLine[] = []
  for (const location of held) {
    if (excluded.has(location.id))
      continue
    if (!names.has(normaliseLegacyText(location.name)))
      continue
    lines.push(parseReportLine({
      class: 'report',
      reason: 'same-name-after-import',
      record: 'location',
      transferproId: location.id,
    }))
  }
  return { ok: true, lines }
}

function samePlace(location: HeldLocation, planned: PlannedLocation): boolean {
  return sameNormalisedPlace(location, planned)
}

/**
 * A lost answer is the only failure that is looked up. Anything else,
 * including an error whose message might carry a response body, becomes
 * a stop line. The line does not repeat the thrown message.
 */
function lostOrStop(error: unknown): 'lost' | { readonly ok: false, readonly line: ReportLine } {
  if (error instanceof LegacyImportInterrupted)
    throw error
  if (error instanceof HttpTransportError && error.reason === 'network')
    return 'lost'
  if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long')
    return { ok: false, line: failureLine('retry-after-too-long', error.status, error.requestId) }
  return { ok: false, line: failureLine('request-failed', undefined, undefined) }
}

function readHeld(response: TransportResponse): HeldLocation[] | ReportLine {
  if (response.status !== 200)
    return requestFailed(response, 'location')
  const parsed = officeLocationListSchema.safeParse(response.body)
  if (!parsed.success)
    return requestFailed(response, 'location')
  return parsed.data.locations.map(location => ({
    id: location.id,
    name: location.name,
    kind: location.kind,
    address: location.address,
    iata: location.iata,
    archivedAt: location.archivedAt,
  }))
}

function readCreatedId(response: TransportResponse): string | undefined {
  if (response.status !== 200 && response.status !== 201)
    return undefined
  const parsed = createdIdSchema.safeParse(response.body)
  return parsed.success ? parsed.data.id : undefined
}

function requestFailed(response: TransportResponse, record: 'location'): ReportLine {
  return failureLine('request-failed', response.status, readRequestId(response), record)
}

function failureLine(
  reason: 'request-failed' | 'retry-after-too-long',
  status: number | undefined,
  requestId: string | undefined,
  record: 'location' = 'location',
): ReportLine {
  const validStatus = status !== undefined && status >= 100 && status <= 599 ? status : undefined
  const validId = requestId !== undefined && requestIdPattern.test(requestId) ? requestId : undefined
  return parseReportLine({
    class: 'stop',
    reason,
    record,
    ...(validStatus === undefined ? {} : { status: validStatus }),
    ...(validId === undefined ? {} : { requestId: validId }),
  })
}

function readRequestId(response: TransportResponse): string | undefined {
  const header = response.headers['x-request-id']
  const body = response.body
  const fromBody = isRecord(body) && typeof body.request_id === 'string' ? body.request_id : undefined
  const candidate = header ?? fromBody
  if (candidate !== undefined && requestIdPattern.test(candidate))
    return candidate
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
