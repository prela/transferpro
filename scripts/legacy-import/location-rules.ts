import type { AirportConfig } from './airport-config'
import type { BookingRow } from './export-model'
import type { LocationPlan, PlannedLocation } from './ports'
import type { ReportLine } from './report'
import type { LocationReviewRow } from './review-list'
import { createHash } from 'node:crypto'
import { locationAddressError, locationNameError } from '../../shared/index'
import { normaliseLegacyText } from './normalise'
import { emptyLocationPlan } from './ports'
import { parseReportLine } from './report'
import { readLocationReviewRows, writeLocationReviewRows } from './review-list'

/**
 * Location rules (ADR-0066). Pure: the same bookings, the same verdicts,
 * and the same airport list always produce the same set. Nothing here
 * reads a port or a file. The caller passes the operator's airport list.
 *
 * That list names the one airport the office entered, by its IATA code,
 * and every spelling the export uses for it. Those spellings stay in the
 * operator's file. They are not copied into this module. The fingerprint
 * covers the export, {@link LOCATION_RULES_VERSION}, and that list, so a
 * review list from location-rules-2, or from a different list, is stale.
 *
 * A pair might be one place when the normalised addresses are equal and
 * the names are not. One name with several addresses is the verdict group.
 * A Location in that group is not also listed in a might-be-one-place pair,
 * so the reviewer has one verdict for it. A pair that differs only by a
 * number is listed for information and is not merged. That case wins over
 * the other two sections.
 *
 * The raw price zone is the endpoint that is not an airport spelling.
 * When neither endpoint is, the destination is the zone of the stay.
 * It is stored beside the Location and never written into the name or
 * the address.
 */

export const LOCATION_RULES_VERSION = 'location-rules-3'

/**
 * One airport's labels, already checked. `labels` are the normalised
 * spellings. An empty string is never a label: the file reader refuses it.
 */
interface AirportMatch {
  readonly iata: string
  readonly labels: ReadonlySet<string>
}

/**
 * The export, the rules version, and the airport list. Spellings are
 * normalised and sorted, so the order in the file does not change the
 * fingerprint. A list written at location-rules-2 hashed only the export
 * and that version, and does not match.
 */
export function locationRulesFingerprint(exportBytes: Uint8Array, airports: AirportConfig): string {
  return createHash('sha256').update(exportBytes).update(`\n${rulesIdentity(airports)}`).digest('hex')
}

function rulesIdentity(airports: AirportConfig): string {
  const labels = [...new Set(airports.spellings.map(normaliseLegacyText))].filter(label => label !== '').sort(compareText)
  return `${LOCATION_RULES_VERSION}\n${airports.iata}\n${labels.join('\n')}`
}

function airportMatch(airports: AirportConfig): AirportMatch {
  return {
    iata: airports.iata,
    labels: new Set(airports.spellings.map(normaliseLegacyText)),
  }
}

export interface LocationRulesOutcome {
  /** Stops and report lines. A line has no name, address, or zone. */
  readonly lines: readonly ReportLine[]
  /**
   * The review list to store. Null when the returned list is stale or
   * invalid, so the verdicts already in it are left as they are.
   */
  readonly listBytes: Uint8Array | null
  /** Empty when any line is a stop. */
  readonly plan: LocationPlan
}

interface ZoneObs {
  readonly value: string
  readonly date: string
}

interface Draft {
  readonly name: string
  readonly address: string | null
  readonly kind: 'hotel' | 'address'
  readonly zones: readonly ZoneObs[]
}

type Section = 'might-be-one-place' | 'needs-a-verdict' | 'number-only'

interface Question {
  readonly rowId: number
  readonly section: Section
  readonly name: string
  readonly address: string
  readonly otherName: string
  readonly otherAddress: string
  readonly leftKey: string
  readonly rightKey: string
  readonly memberKey: string
  readonly groupId: string
}

interface CellVerdict {
  readonly rowId: number
  readonly kind: 'empty' | 'merge' | 'one' | 'different' | 'invalid'
  readonly name: string
  readonly address: string | null
}

/**
 * The resolved Locations and the review list. `returned` is the list file
 * the reviewer sent back, or null when list mode has not written one yet.
 */
export function resolveLocationRules(input: {
  readonly bookings: readonly BookingRow[]
  readonly exportBytes: Uint8Array
  readonly returned: Uint8Array | null
  readonly airports: AirportConfig
}): LocationRulesOutcome {
  const match = airportMatch(input.airports)
  const fingerprint = locationRulesFingerprint(input.exportBytes, input.airports)
  const { drafts, sawAirport } = placesFrom(input.bookings, match)
  const questions = questionsFrom(drafts)
  const read = readVerdicts(input.returned, fingerprint, questions, match)
  if (!read.ok)
    return { lines: read.lines, listBytes: null, plan: emptyLocationPlan() }

  const listBytes = writeLocationReviewRows(fingerprint, questions.map(question => reviewRow(question, fingerprint, read.verdicts.get(question.rowId))))
  const applied = applyVerdicts(drafts, questions, read.verdicts, match)
  if (!applied.ok)
    return { lines: applied.lines, listBytes: null, plan: emptyLocationPlan() }

  const unique = disambiguate(applied.drafts)
  const reports = keptSeparate(questions, read.verdicts)
  if (unique === null) {
    return {
      lines: [routeLimit('name', 'invalid'), ...reports],
      listBytes,
      plan: emptyLocationPlan(),
    }
  }
  const limits = routeLimits(unique)
  if (limits.length > 0)
    return { lines: [...limits, ...reports], listBytes, plan: emptyLocationPlan() }
  return {
    lines: reports,
    listBytes,
    plan: toPlan(unique, sawAirport, match),
  }
}

function placesFrom(bookings: readonly BookingRow[], match: AirportMatch): { readonly drafts: readonly Draft[], readonly sawAirport: boolean } {
  let sawAirport = false
  const hits = new Map<string, SpellingTally[]>()
  for (const booking of bookings) {
    if (endpointIsAirport(booking, match))
      sawAirport = true
    const place = placeOf(booking, match)
    if (place === null)
      continue
    const hit: Hit = { ...place, date: booking.bookingDate, zone: zoneOf(booking, match) }
    const bucket = hits.get(placeKey(place.name, place.address)) ?? []
    const spelling = spellingKey(hit)
    const existing = bucket.find(entry => spellingKey(entry.hit) === spelling)
    if (existing === undefined) {
      bucket.push({ hit, count: 1, latest: hit.date, zones: [{ value: hit.zone, date: hit.date }] })
    }
    else {
      existing.count += 1
      if (hit.date > existing.latest)
        existing.latest = hit.date
      existing.zones.push({ value: hit.zone, date: hit.date })
    }
    hits.set(placeKey(place.name, place.address), bucket)
  }

  const drafts: Draft[] = []
  for (const key of [...hits.keys()].sort(compareText)) {
    const bucket = hits.get(key) ?? []
    const winner = [...bucket].sort(bySpelling)[0]
    if (winner === undefined)
      continue
    // Kind follows the place, not the winning spelling. One accommodation
    // in the pair makes it a hotel even when the address-only spelling
    // is the one that survives. Every booking's zone is kept.
    drafts.push({
      name: winner.hit.name,
      address: winner.hit.address,
      kind: bucket.some(entry => entry.hit.kind === 'hotel') ? 'hotel' : winner.hit.kind,
      zones: bucket.flatMap(entry => entry.zones),
    })
  }
  return { drafts, sawAirport }
}

interface SpellingTally {
  hit: Hit
  count: number
  latest: string
  zones: ZoneObs[]
}

interface Hit {
  readonly name: string
  readonly address: string | null
  readonly kind: 'hotel' | 'address'
  readonly date: string
  readonly zone: string
}

function bySpelling(
  a: { readonly hit: Hit, readonly count: number, readonly latest: string },
  b: { readonly hit: Hit, readonly count: number, readonly latest: string },
): number {
  if (a.count !== b.count)
    return b.count - a.count
  if (a.latest !== b.latest)
    return a.latest < b.latest ? 1 : -1
  const name = compareText(b.hit.name, a.hit.name)
  if (name !== 0)
    return name
  return compareText(b.hit.address ?? '', a.hit.address ?? '')
}

function questionsFrom(drafts: readonly Draft[]): readonly Question[] {
  const sorted = [...drafts].sort((a, b) => compareText(draftKey(a), draftKey(b)))
  const groups = nameGroups(sorted)
  // The group is the one verdict for its members. A might-be-one-place
  // pair that includes one of them is omitted, including the other side.
  const groupedKeys = new Set(groups.flatMap(group => group.members.map(member => draftKey(member))))
  const might: Question[] = []
  const numbers: Question[] = []
  for (let left = 0; left < sorted.length; left++) {
    for (let right = left + 1; right < sorted.length; right++) {
      const a = sorted[left]
      const b = sorted[right]
      if (a === undefined || b === undefined)
        continue
      if (differOnlyByNumber(a, b))
        numbers.push(pairQuestion(0, 'number-only', a, b))
      else if (sameAddress(a, b) && !groupedKeys.has(draftKey(a)) && !groupedKeys.has(draftKey(b)))
        might.push(pairQuestion(0, 'might-be-one-place', a, b))
    }
  }
  const ordered = [
    ...might.sort(byPair),
    ...groups.flatMap(group => group.members.map(member => memberQuestion(group.id, member))),
    ...numbers.sort(byPair),
  ]
  return ordered.map((question, index) => ({ ...question, rowId: index + 1 }))
}

function nameGroups(drafts: readonly Draft[]): { readonly id: string, readonly members: readonly Draft[] }[] {
  const groups: { readonly id: string, readonly members: readonly Draft[] }[] = []
  for (const members of grouped(drafts, draft => normaliseLegacyText(draft.name))) {
    if (members.length < 2 || pairs(members).every(pair => differOnlyByNumber(pair.left, pair.right)))
      continue
    const ordered = [...members].sort((a, b) => compareText(draftKey(a), draftKey(b)))
    const id = draftKey(ordered[0] ?? members[0]!)
    groups.push({ id, members: ordered })
  }
  return groups.sort((a, b) => compareText(a.id, b.id))
}

function readVerdicts(
  returned: Uint8Array | null,
  fingerprint: string,
  questions: readonly Question[],
  match: AirportMatch,
): { readonly ok: true, readonly verdicts: ReadonlyMap<number, CellVerdict> } | { readonly ok: false, readonly lines: readonly ReportLine[] } {
  if (returned === null)
    return { ok: true, verdicts: new Map() }
  const table = readLocationReviewRows(returned)
  if (table === null || table.fingerprint !== fingerprint)
    return { ok: false, lines: [reviewMismatch()] }

  const known = new Set(questions.map(question => question.rowId))
  const verdicts = new Map<number, CellVerdict>()
  const invalid: number[] = []
  for (const row of table.rows) {
    const parsed = parseCell(row, match)
    if (parsed === null) {
      invalid.push(0)
      continue
    }
    if (verdicts.has(parsed.rowId) || !known.has(parsed.rowId) || parsed.kind === 'invalid')
      invalid.push(parsed.rowId)
    else
      verdicts.set(parsed.rowId, parsed)
  }
  const disagreed = groupDisagreements(questions, verdicts)
  const rowIds = [...new Set([...invalid, ...disagreed])].filter(rowId => rowId > 0).sort((a, b) => a - b)
  if (invalid.includes(0) && rowIds.length === 0)
    return { ok: false, lines: [reviewMismatch()] }
  if (rowIds.length > 0)
    return { ok: false, lines: rowIds.map(verdictInvalid) }
  return { ok: true, verdicts }
}

function groupDisagreements(questions: readonly Question[], verdicts: ReadonlyMap<number, CellVerdict>): number[] {
  const rowIds: number[] = []
  for (const members of grouped(questions.filter(question => question.section === 'needs-a-verdict'), question => question.groupId)) {
    const cells = members.map(member => verdicts.get(member.rowId) ?? emptyCell(member.rowId))
    const first = cells[0]
    if (first === undefined)
      continue
    // `different` carries one place name per address, so those names are
    // meant to differ. `one` has a single surviving name and address.
    for (const cell of cells) {
      const kindMismatch = cell.kind !== first.kind || cell.kind === 'merge' || cell.kind === 'invalid'
      const oneMismatch = first.kind === 'one' && (cell.name !== first.name || cell.address !== first.address)
      if (kindMismatch || oneMismatch)
        rowIds.push(cell.rowId)
    }
  }
  for (const question of questions) {
    const cell = verdicts.get(question.rowId)
    if (cell === undefined || cell.kind === 'empty')
      continue
    if (question.section === 'number-only')
      rowIds.push(question.rowId)
    if (question.section === 'might-be-one-place' && cell.kind !== 'merge')
      rowIds.push(question.rowId)
    if (question.section === 'needs-a-verdict' && cell.kind === 'merge')
      rowIds.push(question.rowId)
  }
  return rowIds
}

function applyVerdicts(
  drafts: readonly Draft[],
  questions: readonly Question[],
  verdicts: ReadonlyMap<number, CellVerdict>,
  match: AirportMatch,
): { readonly ok: true, readonly drafts: readonly Draft[] } | { readonly ok: false, readonly lines: readonly ReportLine[] } {
  const touched = new Map<string, number>()
  const overlap: number[] = []
  for (const question of questions) {
    const cell = verdicts.get(question.rowId)
    if (cell === undefined || cell.kind === 'empty')
      continue
    for (const key of keysOf(question)) {
      const previous = touched.get(key)
      if (previous !== undefined)
        overlap.push(question.rowId)
      else
        touched.set(key, question.rowId)
    }
  }
  if (overlap.length > 0)
    return { ok: false, lines: [...new Set(overlap)].sort((a, b) => a - b).map(verdictInvalid) }

  let current = new Map(drafts.map(draft => [draftKey(draft), draft]))
  for (const question of questions.filter(question => question.section === 'might-be-one-place')) {
    const cell = verdicts.get(question.rowId)
    if (cell?.kind !== 'merge')
      continue
    if (isAirportLabel(match, cell.name))
      return { ok: false, lines: [verdictInvalid(question.rowId)] }
    const left = current.get(question.leftKey)
    const right = current.get(question.rightKey)
    if (left === undefined || right === undefined)
      return { ok: false, lines: [verdictInvalid(question.rowId)] }
    current.delete(question.leftKey)
    current.delete(question.rightKey)
    const merged = combine([left, right], { name: cell.name, address: cell.address })
    current = putDraft(current, merged)
  }
  for (const members of grouped(questions.filter(question => question.section === 'needs-a-verdict'), question => question.groupId)) {
    const first = verdicts.get(members[0]?.rowId ?? 0)
    if (first === undefined || first.kind === 'empty')
      continue
    if (first.kind === 'one') {
      if (isAirportLabel(match, first.name))
        return { ok: false, lines: [verdictInvalid(first.rowId)] }
      const found = members.map(member => current.get(member.memberKey))
      if (found.includes(undefined))
        return { ok: false, lines: [verdictInvalid(first.rowId)] }
      for (const member of members)
        current.delete(member.memberKey)
      current = putDraft(current, combine(found.filter(draft => draft !== undefined), { name: first.name, address: first.address }))
      continue
    }
    for (const member of members) {
      const cell = verdicts.get(member.rowId)
      const draft = current.get(member.memberKey)
      if (cell?.kind !== 'different' || draft === undefined || isAirportLabel(match, cell.name))
        return { ok: false, lines: [verdictInvalid(member.rowId)] }
      current.delete(member.memberKey)
      current = putDraft(current, { ...draft, name: cell.name })
    }
  }
  return { ok: true, drafts: [...current.values()] }
}

/**
 * With no verdict, a shared name gains the address head, then the whole
 * address when that is still shared. Repeating covers a name the first
 * pass made equal to some other Location. The same inputs always follow
 * the same rounds, so booking order cannot change the set.
 */
function disambiguate(drafts: readonly Draft[]): readonly Draft[] | null {
  let current = collapse(drafts)
  for (let round = 0; round <= current.length; round++) {
    if (!sharesName(current))
      return current
    current = collapse(current.flatMap(draft => splitSharedNames(draft, current)))
  }
  return null
}

function splitSharedNames(draft: Draft, all: readonly Draft[]): readonly Draft[] {
  const shared = all.filter(other => normaliseLegacyText(other.name) === normaliseLegacyText(draft.name))
  if (shared.length < 2)
    return [draft]
  const prefixed = shared.map(item => ({ ...item, name: joinName(item.name, addressHead(item.address)) }))
  const still = prefixed.filter(item => normaliseLegacyText(item.name) === normaliseLegacyText(joinName(draft.name, addressHead(draft.address))))
  if (still.length < 2)
    return [{ ...draft, name: joinName(draft.name, addressHead(draft.address)) }]
  return [{ ...draft, name: joinName(draft.name, draft.address?.trim() ?? '') }]
}

function routeLimits(drafts: readonly Draft[]): ReportLine[] {
  const lines: ReportLine[] = []
  for (const draft of [...drafts].sort((a, b) => compareText(draftKey(a), draftKey(b)))) {
    const nameError = locationNameError(draft.name)
    if (nameError !== null)
      lines.push(routeLimit('name', nameError === 'empty' ? 'missing' : 'too-long'))
    if (draft.address !== null && locationAddressError(draft.address) !== null)
      lines.push(routeLimit('address', 'too-long'))
  }
  return lines
}

function keptSeparate(questions: readonly Question[], verdicts: ReadonlyMap<number, CellVerdict>): ReportLine[] {
  return questions.filter((question) => {
    if (question.section === 'needs-a-verdict')
      return false
    return (verdicts.get(question.rowId)?.kind ?? 'empty') === 'empty'
  }).map(question => parseReportLine({
    class: 'report',
    reason: 'pair-kept-separate',
    record: 'location',
    rowId: question.rowId,
  }))
}

function toPlan(drafts: readonly Draft[], sawAirport: boolean, match: AirportMatch): LocationPlan {
  const locations: PlannedLocation[] = [...drafts]
    .sort((a, b) => compareText(draftKey(a), draftKey(b)))
    .map(draft => ({
      name: draft.name,
      kind: draft.kind,
      address: draft.address,
      priceZone: pickZone(draft.zones),
    }))
  return { airportIata: sawAirport ? match.iata : null, locations }
}

function reviewRow(question: Question, fingerprint: string, verdict: CellVerdict | undefined): LocationReviewRow {
  const kind = verdict?.kind ?? 'empty'
  return {
    rowId: String(question.rowId),
    section: question.section,
    fingerprint,
    name: question.name,
    address: question.address,
    otherName: question.otherName,
    otherAddress: question.otherAddress,
    verdict: kind === 'empty' ? '' : kind,
    survivingName: kind === 'merge' || kind === 'one' ? (verdict?.name ?? '') : '',
    survivingAddress: kind === 'merge' || kind === 'one' ? (verdict?.address ?? '') : '',
    placeName: kind === 'different' ? (verdict?.name ?? '') : '',
  }
}

function parseCell(row: LocationReviewRow, match: AirportMatch): CellVerdict | null {
  if (!/^[1-9]\d*$/.test(row.rowId))
    return null
  const rowId = Number(row.rowId)
  const verdict = row.verdict.trim()
  const name = row.survivingName.trim()
  const placeName = row.placeName.trim()
  const addressText = row.survivingAddress.trim()
  const address = addressText === '' ? null : addressText
  if (verdict === '' && name === '' && addressText === '' && placeName === '')
    return { rowId, kind: 'empty', name: '', address: null }
  if ((verdict === 'merge' || verdict === 'one') && name !== '' && placeName === '' && !isAirportLabel(match, name))
    return { rowId, kind: verdict, name, address }
  if (verdict === 'different' && placeName !== '' && name === '' && addressText === '' && !isAirportLabel(match, placeName))
    return { rowId, kind: 'different', name: placeName, address: null }
  return { rowId, kind: 'invalid', name: '', address: null }
}

function emptyCell(rowId: number): CellVerdict {
  return { rowId, kind: 'empty', name: '', address: null }
}

function pairQuestion(rowId: number, section: 'might-be-one-place' | 'number-only', left: Draft, right: Draft): Question {
  const [first, second] = draftKey(left) <= draftKey(right) ? [left, right] : [right, left]
  return {
    rowId,
    section,
    name: first.name,
    address: first.address ?? '',
    otherName: second.name,
    otherAddress: second.address ?? '',
    leftKey: draftKey(first),
    rightKey: draftKey(second),
    memberKey: '',
    groupId: '',
  }
}

function memberQuestion(groupId: string, member: Draft): Question {
  return {
    rowId: 0,
    section: 'needs-a-verdict',
    name: member.name,
    address: member.address ?? '',
    otherName: '',
    otherAddress: '',
    leftKey: '',
    rightKey: '',
    memberKey: draftKey(member),
    groupId,
  }
}

function byPair(a: Question, b: Question): number {
  const left = compareText(a.leftKey, b.leftKey)
  return left === 0 ? compareText(a.rightKey, b.rightKey) : left
}

function keysOf(question: Question): readonly string[] {
  if (question.section === 'needs-a-verdict')
    return [question.memberKey]
  return [question.leftKey, question.rightKey]
}

function putDraft(current: Map<string, Draft>, draft: Draft): Map<string, Draft> {
  const next = new Map(current)
  const key = draftKey(draft)
  const existing = next.get(key)
  next.set(key, existing === undefined ? draft : combine([existing, draft], { name: draft.name, address: draft.address }))
  return next
}

function combine(drafts: readonly Draft[], spelling: { readonly name: string, readonly address: string | null }): Draft {
  return {
    name: spelling.name,
    address: spelling.address,
    kind: drafts.some(draft => draft.kind === 'hotel') ? 'hotel' : 'address',
    zones: drafts.flatMap(draft => draft.zones),
  }
}

function collapse(drafts: readonly Draft[]): Draft[] {
  return grouped(drafts, draftKey).map((group) => {
    const first = group[0]
    if (first === undefined || group.length === 1)
      return first ?? group[0]!
    const winner = [...group].sort((a, b) => compareText(a.name, b.name) || compareText(a.address ?? '', b.address ?? ''))[group.length - 1] ?? first
    return combine(group, { name: winner.name, address: winner.address })
  })
}

function sharesName(drafts: readonly Draft[]): boolean {
  const seen = new Set<string>()
  for (const draft of drafts) {
    const name = normaliseLegacyText(draft.name)
    if (seen.has(name))
      return true
    seen.add(name)
  }
  return false
}

function differOnlyByNumber(left: Draft, right: Draft): boolean {
  if (draftKey(left) === draftKey(right))
    return false
  return numberShape(left.name) === numberShape(right.name)
    && numberShape(left.address ?? '') === numberShape(right.address ?? '')
}

function numberShape(value: string): string {
  return normaliseLegacyText(value).replace(/\d+/gu, '#')
}

function sameAddress(left: Draft, right: Draft): boolean {
  return normaliseLegacyText(left.address ?? '') === normaliseLegacyText(right.address ?? '')
}

function endpointIsAirport(booking: BookingRow, match: AirportMatch): boolean {
  return isAirportLabel(match, booking.origin) || isAirportLabel(match, booking.destination) || isAirportLabel(match, booking.accommodation) || isAirportLabel(match, booking.address)
}

function placeOf(booking: BookingRow, match: AirportMatch): { readonly name: string, readonly address: string | null, readonly kind: 'hotel' | 'address' } | null {
  const accommodation = blank(booking.accommodation)
  const address = blank(booking.address)
  if (accommodation !== null) {
    if (isAirportLabel(match, accommodation))
      return null
    return { name: accommodation, address, kind: 'hotel' }
  }
  if (address !== null && !isAirportLabel(match, address))
    return { name: address, address, kind: 'address' }
  return null
}

/**
 * The zone is the end that is not the airport. Two ordinary ends keep the
 * destination: that is the end where the stay is. Two airport ends have
 * no zone. The raw text is kept, not the normalised form.
 */
function zoneOf(booking: BookingRow, match: AirportMatch): string {
  const origin = blank(booking.origin) ?? ''
  const destination = blank(booking.destination) ?? ''
  const originAirport = isAirportLabel(match, origin)
  const destinationAirport = isAirportLabel(match, destination)
  if (originAirport === destinationAirport)
    return destinationAirport ? '' : destination
  return originAirport ? destination : origin
}

function pickZone(zones: readonly ZoneObs[]): string {
  const byValue = new Map<string, { count: number, latest: string }>()
  for (const zone of zones) {
    const found = byValue.get(zone.value)
    if (found === undefined) {
      byValue.set(zone.value, { count: 1, latest: zone.date })
    }
    else {
      found.count += 1
      if (zone.date > found.latest)
        found.latest = zone.date
    }
  }
  let winner = ''
  let best: { count: number, latest: string } | null = null
  for (const [value, stats] of byValue) {
    const better = best === null
      || stats.count > best.count
      || (stats.count === best.count && (stats.latest > best.latest || (stats.latest === best.latest && compareText(value, winner) > 0)))
    if (better) {
      winner = value
      best = stats
    }
  }
  return winner
}

function isAirportLabel(match: AirportMatch, value: string | null): boolean {
  const text = blank(value)
  return text !== null && match.labels.has(normaliseLegacyText(text))
}

function blank(value: string | null): string | null {
  if (value === null)
    return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

function placeKey(name: string, address: string | null): string {
  return `${normaliseLegacyText(name)}\0${normaliseLegacyText(address ?? '')}`
}

function draftKey(draft: Draft): string {
  return placeKey(draft.name, draft.address)
}

function spellingKey(hit: Hit): string {
  return `${hit.kind}\0${hit.name}\0${hit.address ?? ''}`
}

function addressHead(address: string | null): string {
  if (address === null)
    return ''
  const trimmed = address.trim()
  const comma = trimmed.indexOf(',')
  return (comma === -1 ? trimmed : trimmed.slice(0, comma)).trim()
}

function joinName(name: string, part: string): string {
  const trimmed = part.trim()
  return trimmed === '' ? name : `${name}, ${trimmed}`
}

function pairs(members: readonly Draft[]): { readonly left: Draft, readonly right: Draft }[] {
  const found: { readonly left: Draft, readonly right: Draft }[] = []
  for (let left = 0; left < members.length; left++) {
    for (let right = left + 1; right < members.length; right++) {
      const a = members[left]
      const b = members[right]
      if (a !== undefined && b !== undefined)
        found.push({ left: a, right: b })
    }
  }
  return found
}

function grouped<T>(items: readonly T[], keyOf: (item: T) => string): T[][] {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const found = map.get(key) ?? []
    found.push(item)
    map.set(key, found)
  }
  return [...map.keys()].sort(compareText).map(key => map.get(key) ?? [])
}

/** Code-unit order. Locale sort would change the surviving spelling between machines. */
function compareText(left: string, right: string): number {
  if (left < right)
    return -1
  if (left > right)
    return 1
  return 0
}

function reviewMismatch(): ReportLine {
  return parseReportLine({ class: 'stop', reason: 'review-list-mismatch', record: 'review-list' })
}

function verdictInvalid(rowId: number): ReportLine {
  return parseReportLine({ class: 'stop', reason: 'verdict-invalid', record: 'review-list', rowId })
}

function routeLimit(field: 'name' | 'address', fault: 'missing' | 'too-long' | 'invalid'): ReportLine {
  return parseReportLine({ class: 'stop', reason: 'route-limit', record: 'location', field, fault })
}
