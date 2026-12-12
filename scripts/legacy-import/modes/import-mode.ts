import type { HeldClient, HeldPartner } from '../client-partner-plan'
import type { HeldLocation } from '../location-plan'
import type { LegacyImportMode, ModeResult } from '../mode'
import type { Part2, PlannedClient, PlannedLocation, PlannedPartner, ProvenanceRecord, TransportResponse } from '../ports'
import type { ReportLine } from '../report'
import type { SignedCheck } from './check'
import { z } from 'zod'
import {
  clientBillingSchema,
  clientListSchema,
  clientNoteSchema,
  officeLocationListSchema,
  parseClientBillingSave,
  parseClientNoteSave,
  parseCreateClient,
  parseCreatePartner,
  partnerListSchema,
} from '../../../shared/index'
import { clientSourceKey, partnerSourceKey, sameHeldClient, sameHeldPartner, sameNormalisedName } from '../client-partner-plan'
import { HttpTransportError } from '../http-transport'
import { locationSourceKey, sameNormalisedPlace } from '../location-plan'
import { normaliseLegacyText } from '../normalise'
import { LegacyImportInterrupted } from '../operator-error'
import { parseReportLine } from '../report'
import { withSignedCheck } from './check'

/**
 * Import mode (ADR-0066). The whole check runs in this process, on this
 * session, and a create is sent only when that check has no stop.
 * The write order is Locations, then Partners, then Clients. A Partner is
 * one request. A Client is the create, then the billing details, then the
 * Client note. The map and part 1 are written after each create, before
 * the next step, so a crash loses at most the request in flight. A resume
 * finishes only the Client steps the card does not already hold.
 *
 * A lost answer (the request never returned) is looked up before it is
 * sent again. Any other error stops: the report so far, then the sign-out
 * in the check, then the archive close in the operator command.
 * The closing look runs only after every write has succeeded. It covers
 * Locations, Partners, and Clients.
 */

const LOCATIONS = '/api/locations?includeArchived=true'
const PARTNERS = '/api/partners?includeArchived=true'
const CLIENTS = '/api/clients'
const CREATE_LOCATION = '/api/locations'
const CREATE_PARTNER = '/api/partners'
const CREATE_CLIENT = '/api/clients'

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
  const catalogueClientIds = new Set(checked.clients.map(client => client.id))

  for (const planned of part2.locationPlan.locations) {
    const key = locationSourceKey(planned.name, planned.address)
    const mapped = part2.map.find(entry => entry.record === 'location' && entry.sourceKey === key)
    if (mapped !== undefined) {
      const saved = await rememberOrStop(staging, { part2, part1, importedOn, tenantId: checked.tenantId, server: checked.server }, locationRecord(planned), mapped.transferproId, lines)
      if (!saved.ok)
        return saved.result
      part2 = saved.part2
      part1 = saved.part1
      knownIds.add(mapped.transferproId)
      continue
    }

    const adopted = adoptedId(checked, planned)
    if (adopted !== undefined) {
      const saved = await rememberOrStop(staging, { part2, part1, importedOn, tenantId: checked.tenantId, server: checked.server }, locationRecord(planned), adopted, lines)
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
    const saved = await rememberOrStop(staging, { part2, part1, importedOn, tenantId: checked.tenantId, server: checked.server }, locationRecord(planned), created.id, lines)
    if (!saved.ok)
      return saved.result
    part2 = saved.part2
    part1 = saved.part1
    knownIds.add(created.id)
  }

  const partnersWritten = await writePartners(staging, checked, { part2, part1, importedOn, lines })
  if (!partnersWritten.ok)
    return partnersWritten.result
  part2 = partnersWritten.part2
  part1 = partnersWritten.part1

  const clientsWritten = await writeClients(staging, checked, { part2, part1, importedOn, lines, catalogueClientIds })
  if (!clientsWritten.ok)
    return clientsWritten.result
  part2 = clientsWritten.part2
  part1 = clientsWritten.part1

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

function heldState(checked: SignedCheck, state: { readonly importedOn: string }, part2: Part2, part1: ProvenanceRecord[]): RememberState {
  return {
    part2,
    part1,
    importedOn: state.importedOn,
    tenantId: checked.tenantId,
    server: checked.server,
  }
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
  remembered: RememberedRecord,
  transferproId: string,
  lines: readonly ReportLine[],
): Promise<
  | { readonly ok: true, readonly part2: Part2, readonly part1: ProvenanceRecord[] }
  | { readonly ok: false, readonly result: ModeResult }
> {
  try {
    const saved = await remember(staging, state, remembered, transferproId)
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
  remembered: RememberedRecord,
  transferproId: string,
): Promise<{ readonly part2: Part2, readonly part1: ProvenanceRecord[] }> {
  let part2 = state.part2
  let part1 = state.part1
  const mapped = part2.map.some(entry =>
    entry.record === remembered.record && entry.sourceKey === remembered.sourceKey && entry.transferproId === transferproId)
  if (!mapped) {
    part2 = {
      ...part2,
      target: part2.target ?? { tenantId: state.tenantId, server: state.server },
      map: [...part2.map, { record: remembered.record, transferproId, sourceKey: remembered.sourceKey }],
    }
    await staging.writePart2(part2)
  }
  if (!part1.some(record => record.transferproId === transferproId)) {
    part1 = [...part1, {
      transferproId,
      record: remembered.record,
      // A Client and a Partner have no price zone. Empty keeps part 1 free of names.
      priceZone: remembered.priceZone,
      importedOn: state.importedOn,
    }]
    await staging.writePart1(part1)
  }
  return { part2, part1 }
}

interface RememberedRecord {
  readonly record: 'location' | 'client' | 'partner'
  readonly sourceKey: string
  readonly priceZone: string
}

function locationRecord(planned: PlannedLocation): RememberedRecord {
  return {
    record: 'location',
    sourceKey: locationSourceKey(planned.name, planned.address),
    priceZone: planned.priceZone,
  }
}

function adoptedId(checked: SignedCheck, planned: PlannedLocation): string | undefined {
  for (const line of checked.plan.lines) {
    if (line.reason !== 'record-adopted' || line.record !== 'location' || line.transferproId === undefined)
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
    const response = await checked.send('POST', CREATE_LOCATION, body, checked.tenantId)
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
    const response = await checked.send('POST', CREATE_LOCATION, body, checked.tenantId)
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

interface WriteState {
  readonly part2: Part2
  readonly part1: ProvenanceRecord[]
  readonly importedOn: string
  readonly lines: ReportLine[]
}

type WriteFollow = { readonly ok: true, readonly part2: Part2, readonly part1: ProvenanceRecord[] } | { readonly ok: false, readonly result: ModeResult }

/**
 * Partners after Locations. One request each. A mapped or identical Partner
 * is not created again. Phone and email ride on that one create and are
 * never patched later.
 */
async function writePartners(
  staging: {
    writePart1: (records: readonly ProvenanceRecord[]) => Promise<void>
    writePart2: (part2: Part2) => Promise<void>
  },
  checked: SignedCheck,
  state: WriteState,
): Promise<WriteFollow> {
  let part2 = state.part2
  let part1 = state.part1
  const knownIds = new Set(checked.partners.map(partner => partner.id))
  for (const planned of part2.clientPartnerPlan.partners) {
    const key = partnerSourceKey(planned.name)
    const remembered: RememberedRecord = { record: 'partner', sourceKey: key, priceZone: '' }
    const mapped = part2.map.find(entry => entry.record === 'partner' && entry.sourceKey === key)
    const adopted = mapped?.transferproId ?? adoptedPartnerId(checked, planned)
    if (adopted !== undefined) {
      const saved = await rememberOrStop(staging, heldState(checked, state, part2, part1), remembered, adopted, state.lines)
      if (!saved.ok)
        return saved
      part2 = saved.part2
      part1 = saved.part1
      knownIds.add(adopted)
      continue
    }
    const created = await createPartner(checked, planned, knownIds)
    if (!created.ok)
      return { ok: false, result: { built: true, report: [...state.lines, created.line], plannedWrites: [] } }
    const saved = await rememberOrStop(staging, heldState(checked, state, part2, part1), remembered, created.id, state.lines)
    if (!saved.ok)
      return saved
    part2 = saved.part2
    part1 = saved.part1
    knownIds.add(created.id)
  }
  return { ok: true, part2, part1 }
}

function adoptedPartnerId(checked: SignedCheck, planned: PlannedPartner): string | undefined {
  for (const line of checked.plan.lines) {
    if (line.reason !== 'record-adopted' || line.record !== 'partner' || line.transferproId === undefined)
      continue
    const held = checked.partners.find(partner => partner.id === line.transferproId)
    if (held !== undefined && sameHeldPartner(held, planned))
      return held.id
  }
  return undefined
}

async function createPartner(
  checked: SignedCheck,
  planned: PlannedPartner,
  knownIds: ReadonlySet<string>,
): Promise<{ readonly ok: true, readonly id: string } | { readonly ok: false, readonly line: ReportLine }> {
  let body: { readonly name: string, readonly phone: string | null, readonly email: string | null, readonly note: string | null }
  try {
    const created = parseCreatePartner({
      name: planned.name,
      phone: planned.phone,
      email: planned.email,
      note: planned.note,
    })
    body = { name: created.name, phone: created.phone, email: created.email, note: created.note }
  }
  catch {
    return { ok: false, line: schemaStop('partner') }
  }
  return createOnce(checked, {
    path: CREATE_PARTNER,
    body,
    record: 'partner',
    knownIds,
    find: response => findHeldPartner(response, planned, knownIds),
  })
}

/**
 * Clients last. Right before a create, the Client list is read again.
 * A Client of the same normalised name that was not on the check's list
 * is a stop: a Client cannot be archived, so a double would stay.
 * The id is stored only for a Client this import created. Billing details
 * and the note are then written only when that card is still empty. A row
 * that is already there is a report line and is not overwritten. A 409 is
 * that same report: the route refused the second first-save and wrote
 * nothing. A Client that was adopted is left as it is: this import did
 * not create it, so its card is not filled and its id is not stored.
 */
async function writeClients(
  staging: {
    writePart1: (records: readonly ProvenanceRecord[]) => Promise<void>
    writePart2: (part2: Part2) => Promise<void>
  },
  checked: SignedCheck,
  state: WriteState & { readonly catalogueClientIds: ReadonlySet<string> },
): Promise<WriteFollow> {
  let part2 = state.part2
  let part1 = state.part1
  for (const planned of part2.clientPartnerPlan.clients) {
    const key = clientSourceKey(planned.name, planned.kind)
    const remembered: RememberedRecord = { record: 'client', sourceKey: key, priceZone: '' }
    const mapped = part2.map.find(entry => entry.record === 'client' && entry.sourceKey === key)
    // An adopted Client is already on the check report. Storing its id would
    // make the next run treat the card as one this import created.
    if (mapped === undefined && adoptedClientId(checked, planned) !== undefined)
      continue
    let id = mapped?.transferproId
    if (id === undefined) {
      const created = await createClient(checked, planned, state.catalogueClientIds)
      if (!created.ok)
        return { ok: false, result: { built: true, report: [...state.lines, ...created.lines], plannedWrites: [] } }
      id = created.id
    }
    const saved = await rememberOrStop(staging, heldState(checked, state, part2, part1), remembered, id, state.lines)
    if (!saved.ok)
      return saved
    part2 = saved.part2
    part1 = saved.part1
    if (planned.billing !== null) {
      const billing = await writeBillingIfAbsent(checked, id, planned)
      if (!billing.ok)
        return { ok: false, result: { built: true, report: [...state.lines, billing.line], plannedWrites: [] } }
      if (billing.already)
        state.lines.push(alreadyThere('billing-already-present', planned.rowId, id))
    }
    if (planned.note !== null) {
      const note = await writeNoteIfAbsent(checked, id, planned)
      if (!note.ok)
        return { ok: false, result: { built: true, report: [...state.lines, note.line], plannedWrites: [] } }
      if (note.already)
        state.lines.push(alreadyThere('note-already-present', planned.rowId, id))
    }
  }
  return { ok: true, part2, part1 }
}

function adoptedClientId(checked: SignedCheck, planned: PlannedClient): string | undefined {
  for (const line of checked.plan.lines) {
    if (line.reason !== 'record-adopted' || line.record !== 'client' || line.transferproId === undefined)
      continue
    const held = checked.clients.find(client => client.id === line.transferproId)
    if (held !== undefined && sameHeldClient(held, planned))
      return held.id
  }
  return undefined
}

async function createClient(
  checked: SignedCheck,
  planned: PlannedClient,
  catalogueIds: ReadonlySet<string>,
): Promise<{ readonly ok: true, readonly id: string } | { readonly ok: false, readonly lines: readonly ReportLine[] }> {
  const guard = await clientsOfThisName(checked, planned, catalogueIds)
  if (!guard.ok)
    return { ok: false, lines: [guard.line] }
  if (guard.appeared.length > 0)
    return { ok: false, lines: guard.appeared.map(client => nameConflict('client', client.id)) }
  let body: { readonly name: string, readonly kind: PlannedClient['kind'] }
  try {
    const created = parseCreateClient({ name: planned.name, kind: planned.kind })
    body = { name: created.name, kind: created.kind }
  }
  catch {
    return { ok: false, lines: [schemaStop('client')] }
  }
  const created = await createOnce(checked, {
    path: CREATE_CLIENT,
    body,
    record: 'client',
    knownIds: catalogueIds,
    find: response => findHeldClient(response, planned, catalogueIds),
  })
  if (!created.ok)
    return { ok: false, lines: [created.line] }
  return { ok: true, id: created.id }
}

/**
 * Ids from the check's list are not "appeared". A Client this run has not
 * yet created is absent from that list. One that showed up since is a stop,
 * whatever its kind: the create has not been sent, so it is not ours.
 */
async function clientsOfThisName(
  checked: SignedCheck,
  planned: PlannedClient,
  catalogueIds: ReadonlySet<string>,
): Promise<
  | { readonly ok: true, readonly appeared: readonly HeldClient[] }
  | { readonly ok: false, readonly line: ReportLine }
> {
  let response: TransportResponse
  try {
    response = await checked.send('GET', CLIENTS)
  }
  catch (error) {
    if (error instanceof LegacyImportInterrupted)
      throw error
    if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long')
      return { ok: false, line: failureLine('retry-after-too-long', error.status, error.requestId, 'client') }
    return { ok: false, line: failureLine('request-failed', undefined, undefined, 'client') }
  }
  const listed = readClients(response)
  if (!Array.isArray(listed))
    return { ok: false, line: listed }
  return {
    ok: true,
    appeared: listed.filter(client => !catalogueIds.has(client.id) && sameNormalisedName(client, planned)),
  }
}

async function writeBillingIfAbsent(
  checked: SignedCheck,
  clientId: string,
  planned: PlannedClient,
): Promise<{ readonly ok: true, readonly already: boolean } | { readonly ok: false, readonly line: ReportLine }> {
  if (planned.billing === null)
    return { ok: true, already: false }
  let body: unknown
  try {
    const saved = parseClientBillingSave(planned.billing)
    body = {
      legalName: saved.legalName,
      country: saved.country,
      oib: saved.oib,
      vatId: saved.vatId,
      address: saved.address,
      guestNameOnInvoice: saved.guestNameOnInvoice,
    }
  }
  catch {
    return { ok: false, line: schemaStop('client') }
  }
  return putIfAbsent(checked, {
    path: `/api/clients/${clientId}/billing-details`,
    body,
    present: response => billingPresent(response),
  })
}

async function writeNoteIfAbsent(
  checked: SignedCheck,
  clientId: string,
  planned: PlannedClient,
): Promise<{ readonly ok: true, readonly already: boolean } | { readonly ok: false, readonly line: ReportLine }> {
  if (planned.note === null)
    return { ok: true, already: false }
  let body: unknown
  try {
    const saved = parseClientNoteSave({ note: planned.note })
    body = { note: saved.note }
  }
  catch {
    return { ok: false, line: schemaStop('client') }
  }
  return putIfAbsent(checked, {
    path: `/api/clients/${clientId}/note`,
    body,
    present: response => notePresent(response),
  })
}

/**
 * Read first. A present card is left as it is. A lost PUT is read again:
 * a card that now exists was not overwritten, and the step is done.
 * 409 is the route's own refusal of a second first-save.
 */
async function putIfAbsent(
  checked: SignedCheck,
  step: {
    readonly path: string
    readonly body: unknown
    readonly present: (response: TransportResponse) => boolean | ReportLine
  },
): Promise<{ readonly ok: true, readonly already: boolean } | { readonly ok: false, readonly line: ReportLine }> {
  const current = await cardIsPresent(checked, step.path, step.present)
  if (current === 'stop')
    return { ok: false, line: failureLine('request-failed', undefined, undefined, 'client') }
  if (typeof current !== 'boolean')
    return { ok: false, line: current }
  if (current)
    return { ok: true, already: true }
  const sent = await putCard(checked, step.path, step.body)
  if (sent === 'lost') {
    const after = await cardIsPresent(checked, step.path, step.present)
    if (after === true)
      return { ok: true, already: false }
    if (after === false) {
      const retry = await putCard(checked, step.path, step.body)
      if (retry === 'lost') {
        const last = await cardIsPresent(checked, step.path, step.present)
        if (last === true)
          return { ok: true, already: false }
        if (last === false)
          return { ok: false, line: failureLine('request-failed', undefined, undefined, 'client') }
        if (last === 'stop')
          return { ok: false, line: failureLine('request-failed', undefined, undefined, 'client') }
        return { ok: false, line: last }
      }
      if (retry === 'present')
        return { ok: true, already: true }
      if (retry === 'saved')
        return { ok: true, already: false }
      return { ok: false, line: retry }
    }
    if (after === 'stop')
      return { ok: false, line: failureLine('request-failed', undefined, undefined, 'client') }
    return { ok: false, line: after }
  }
  if (sent === 'present')
    return { ok: true, already: true }
  if (sent === 'saved')
    return { ok: true, already: false }
  return { ok: false, line: sent }
}

async function cardIsPresent(
  checked: SignedCheck,
  path: string,
  present: (response: TransportResponse) => boolean | ReportLine,
): Promise<boolean | ReportLine | 'stop'> {
  try {
    const response = await checked.send('GET', path)
    return present(response)
  }
  catch (error) {
    if (error instanceof LegacyImportInterrupted)
      throw error
    if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long')
      return failureLine('retry-after-too-long', error.status, error.requestId, 'client')
    return 'stop'
  }
}

type PutResult = 'saved' | 'present' | 'lost' | ReportLine

async function putCard(checked: SignedCheck, path: string, body: unknown): Promise<PutResult> {
  try {
    const response = await checked.send('PUT', path, body, checked.tenantId)
    if (response.status === 409)
      return 'present'
    if (response.status === 200 || response.status === 201)
      return 'saved'
    return requestFailed(response, 'client')
  }
  catch (error) {
    const stopped = lostOrStop(error, 'client')
    if (stopped === 'lost')
      return 'lost'
    return stopped.line
  }
}

function billingPresent(response: TransportResponse): boolean | ReportLine {
  if (response.status !== 200)
    return requestFailed(response, 'client')
  const parsed = clientBillingSchema.safeParse(response.body)
  if (!parsed.success)
    return requestFailed(response, 'client')
  return parsed.data.version !== null
}

function notePresent(response: TransportResponse): boolean | ReportLine {
  if (response.status !== 200)
    return requestFailed(response, 'client')
  const parsed = clientNoteSchema.safeParse(response.body)
  if (!parsed.success)
    return requestFailed(response, 'client')
  return parsed.data.version !== null
}

/**
 * One create, then one lookup, then one more create. `find` names a row
 * this run did not already know. A status that is not a create is a stop.
 */
async function createOnce(
  checked: SignedCheck,
  input: {
    readonly path: string
    readonly body: unknown
    readonly record: 'client' | 'partner'
    readonly knownIds: ReadonlySet<string>
    readonly find: (response: TransportResponse) => Lookup
  },
): Promise<{ readonly ok: true, readonly id: string } | { readonly ok: false, readonly line: ReportLine }> {
  try {
    const response = await checked.send('POST', input.path, input.body, checked.tenantId)
    const id = readCreatedId(response)
    if (id !== undefined)
      return { ok: true, id }
    return { ok: false, line: requestFailed(response, input.record) }
  }
  catch (error) {
    const stopped = lostOrStop(error, input.record)
    if (stopped !== 'lost')
      return stopped
  }
  const looked = await lookup(checked, input.record, input.find)
  if (looked.kind === 'stop')
    return { ok: false, line: looked.line }
  if (looked.kind === 'found')
    return { ok: true, id: looked.id }
  try {
    const response = await checked.send('POST', input.path, input.body, checked.tenantId)
    const id = readCreatedId(response)
    if (id !== undefined)
      return { ok: true, id }
    return { ok: false, line: requestFailed(response, input.record) }
  }
  catch (error) {
    const stopped = lostOrStop(error, input.record)
    if (stopped !== 'lost')
      return stopped
  }
  const again = await lookup(checked, input.record, input.find)
  if (again.kind === 'found')
    return { ok: true, id: again.id }
  if (again.kind === 'stop')
    return { ok: false, line: again.line }
  return { ok: false, line: failureLine('request-failed', undefined, undefined, input.record) }
}

async function lookup(
  checked: SignedCheck,
  record: 'client' | 'partner',
  find: (response: TransportResponse) => Lookup,
): Promise<Lookup> {
  try {
    const response = await checked.send('GET', record === 'partner' ? PARTNERS : CLIENTS)
    return find(response)
  }
  catch (error) {
    if (error instanceof LegacyImportInterrupted)
      throw error
    if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long')
      return { kind: 'stop', line: failureLine('retry-after-too-long', error.status, error.requestId, record) }
    return { kind: 'stop', line: failureLine('request-failed', undefined, undefined, record) }
  }
}

function findHeldPartner(response: TransportResponse, planned: PlannedPartner, knownIds: ReadonlySet<string>): Lookup {
  const held = readPartners(response)
  if (!Array.isArray(held))
    return { kind: 'stop', line: held }
  const created = held.find(partner => !knownIds.has(partner.id) && sameHeldPartner(partner, planned))
  if (created === undefined)
    return { kind: 'absent' }
  return { kind: 'found', id: created.id }
}

/**
 * After a lost Client create, the same name and kind is the row we sent.
 * Another kind with that name is a stop, and the create is not sent again.
 */
function findHeldClient(response: TransportResponse, planned: PlannedClient, knownIds: ReadonlySet<string>): Lookup {
  const held = readClients(response)
  if (!Array.isArray(held))
    return { kind: 'stop', line: held }
  const fresh = held.filter(client => !knownIds.has(client.id) && sameNormalisedName(client, planned))
  const otherKind = fresh.find(client => client.kind !== planned.kind)
  if (otherKind !== undefined)
    return { kind: 'stop', line: nameConflict('client', otherKind.id) }
  const created = fresh.find(client => client.kind === planned.kind)
  if (created === undefined)
    return { kind: 'absent' }
  return { kind: 'found', id: created.id }
}

function readPartners(response: TransportResponse): HeldPartner[] | ReportLine {
  if (response.status !== 200)
    return requestFailed(response, 'partner')
  const parsed = partnerListSchema.safeParse(response.body)
  if (!parsed.success)
    return requestFailed(response, 'partner')
  return parsed.data.partners.map(partner => ({
    id: partner.id,
    name: partner.name,
    archivedAt: partner.archivedAt,
  }))
}

function readClients(response: TransportResponse): HeldClient[] | ReportLine {
  if (response.status !== 200)
    return requestFailed(response, 'client')
  const parsed = clientListSchema.safeParse(response.body)
  if (!parsed.success)
    return requestFailed(response, 'client')
  return parsed.data.clients.map(client => ({
    id: client.id,
    name: client.name,
    kind: client.kind,
  }))
}

function nameConflict(record: 'client' | 'partner', id: string): ReportLine {
  const parsed = z.uuid().safeParse(id)
  return parseReportLine({
    class: 'stop',
    reason: 'name-conflict',
    record,
    ...(parsed.success ? { transferproId: parsed.data } : {}),
  })
}

function alreadyThere(reason: 'billing-already-present' | 'note-already-present', rowId: number, id: string): ReportLine {
  return parseReportLine({
    class: 'report',
    reason,
    record: 'client',
    rowId,
    transferproId: id,
  })
}

function schemaStop(record: 'client' | 'partner'): ReportLine {
  return parseReportLine({ class: 'stop', reason: 'route-limit', record, field: 'name', fault: 'invalid' })
}

/**
 * After a complete run, a record that shares a normalised name with one
 * this import holds, and that this run did not create or adopt and the
 * map did not already name, is a report line. A stop skips this read.
 * Locations, Partners, and Clients are each read. Archived Partners count.
 */
async function closingLook(
  checked: SignedCheck,
  part2: Part2,
): Promise<{ readonly ok: true, readonly lines: readonly ReportLine[] } | { readonly ok: false, readonly line: ReportLine }> {
  const locations = await listed(checked, 'GET', LOCATIONS, 'location', readHeld)
  if (!Array.isArray(locations))
    return { ok: false, line: locations }
  const partners = await listed(checked, 'GET', PARTNERS, 'partner', readPartners)
  if (!Array.isArray(partners))
    return { ok: false, line: partners }
  const clients = await listed(checked, 'GET', CLIENTS, 'client', readClients)
  if (!Array.isArray(clients))
    return { ok: false, line: clients }

  const lines: ReportLine[] = []
  // The map holds what this import created, including a previous run.
  // An adopted id is on the check report and is not stored, so it is
  // excluded here too. A hand-typed row with the same name is in neither.
  pushSameNames(lines, 'location', locations, part2.locationPlan.locations.map(location => location.name), part2, checked)
  pushSameNames(lines, 'partner', partners, part2.clientPartnerPlan.partners.map(partner => partner.name), part2, checked)
  pushSameNames(lines, 'client', clients, part2.clientPartnerPlan.clients.map(client => client.name), part2, checked)
  return { ok: true, lines }
}

async function listed<T>(
  checked: SignedCheck,
  method: 'GET',
  path: string,
  record: 'location' | 'client' | 'partner',
  read: (response: TransportResponse) => T[] | ReportLine,
): Promise<T[] | ReportLine> {
  try {
    return read(await checked.send(method, path))
  }
  catch (error) {
    if (error instanceof LegacyImportInterrupted)
      throw error
    if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long')
      return failureLine('retry-after-too-long', error.status, error.requestId, record)
    return failureLine('request-failed', undefined, undefined, record)
  }
}

function pushSameNames(
  lines: ReportLine[],
  record: 'location' | 'client' | 'partner',
  held: readonly { readonly id: string, readonly name: string }[],
  plannedNames: readonly string[],
  part2: Part2,
  checked: SignedCheck,
): void {
  const names = new Set(plannedNames.map(name => normaliseLegacyText(name)))
  const excluded = new Set(part2.map.filter(entry => entry.record === record).map(entry => entry.transferproId))
  for (const line of checked.plan.lines) {
    if (line.reason === 'record-adopted' && line.record === record && line.transferproId !== undefined)
      excluded.add(line.transferproId)
  }
  for (const row of held) {
    if (excluded.has(row.id))
      continue
    if (!names.has(normaliseLegacyText(row.name)))
      continue
    lines.push(parseReportLine({
      class: 'report',
      reason: 'same-name-after-import',
      record,
      transferproId: row.id,
    }))
  }
}

function samePlace(location: HeldLocation, planned: PlannedLocation): boolean {
  return sameNormalisedPlace(location, planned)
}

/**
 * A lost answer is the only failure that is looked up. Anything else,
 * including an error whose message might carry a response body, becomes
 * a stop line. The line does not repeat the thrown message.
 */
function lostOrStop(error: unknown, record: 'location' | 'client' | 'partner' = 'location'): 'lost' | { readonly ok: false, readonly line: ReportLine } {
  if (error instanceof LegacyImportInterrupted)
    throw error
  if (error instanceof HttpTransportError && error.reason === 'network')
    return 'lost'
  if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long')
    return { ok: false, line: failureLine('retry-after-too-long', error.status, error.requestId, record) }
  return { ok: false, line: failureLine('request-failed', undefined, undefined, record) }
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

function requestFailed(response: TransportResponse, record: 'location' | 'client' | 'partner'): ReportLine {
  return failureLine('request-failed', response.status, readRequestId(response), record)
}

function failureLine(
  reason: 'request-failed' | 'retry-after-too-long',
  status: number | undefined,
  requestId: string | undefined,
  record: 'location' | 'client' | 'partner' = 'location',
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
