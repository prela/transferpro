import type { ClientKind } from '../../shared/index'
import type { BusinessPartnerReviewRow } from './business-partner-review-list'
import type { BookingRow, BusinessPartnerRow } from './export-model'
import type { BusinessPartnerContact, ClientPartnerPlan, PlannedClient, PlannedClientBilling, PlannedPartner } from './ports'
import type { ReportLine } from './report'
import { createHash } from 'node:crypto'
import {
  BILLING_ADDRESS_MAX_LENGTH,
  BILLING_OIB_COUNTRY,
  CLIENT_KINDS,
  CLIENT_NOTE_MAX_LENGTH,
  clientNameError,
  DRIVER_EMAIL_MAX_LENGTH,
  DRIVER_PHONE_MAX_LENGTH,
  driverEmailSchema,
  driverPhoneSchema,
  isValidOib,
  parseClientBillingSave,
  parseClientNoteSave,
  parseCreateClient,
  parseCreatePartner,
  PARTNER_NAME_MAX_LENGTH,
  PARTNER_NOTE_MAX_LENGTH,
} from '../../shared/index'
import { readBusinessPartnerReviewRows, writeBusinessPartnerReviewRows } from './business-partner-review-list'
import { normaliseLegacyText } from './normalise'
import { emptyClientPartnerPlan } from './ports'
import { parseReportLine } from './report'

/**
 * Business-partner rules (ADR-0066). Pure: the same rows and the same
 * verdicts always produce the same Clients and Partners. Nothing here
 * reads a port.
 *
 * A row has a booking when a booking's partner id matches the row's
 * partner id, after trim. The count column is not that fact. The active
 * flag and the export's own business or consumer mark are not read: a
 * verdict is the only thing that changes the default.
 *
 * A row with a booking enters as a Client of kind agency unless a verdict
 * says otherwise. Every other row enters only by a verdict. A verdict
 * that lets a row in names a Client kind, a Partner, or both. Anything
 * else is a stop. An explicit "out" stays out and is not "no verdict".
 *
 * Billing is composed only for a Client of kind agency or hotel whose
 * row has a street, a postcode, a town, and an OIB that passes the shared
 * check. The legal name is the row's name, the country is HR, the address
 * is those three parts, the VAT id is empty, and the guest-name flag is
 * off. The row's own country is not the billing country. The list shows
 * that composition only for a Client this run would give it to, so the
 * reviewer sees what the import will write.
 *
 * The office reads the Client note, so the labels stay the Croatian words
 * the owner fixed. A blank value is left out. A value that has text keeps
 * the cell as it arrived, spaces included. A Partner's note keeps only
 * the payment term. No contact person is planned: the sheet names none.
 * Every row's raw phone, emails, and payment term are kept on part 2,
 * including a row that stays out (ADR-0067).
 * A Partner's email is the operational email when that cell has one, and
 * the billing email otherwise. Neither email nor the phone is written on
 * the review list.
 */

export const BUSINESS_PARTNER_RULES_VERSION = 'business-partner-rules-1'

const paymentLabel = 'Rok plaćanja:'
const billingEmailLabel = 'E-mail za račune:'
const phoneLabel = 'Telefon:'

export function businessPartnerRulesFingerprint(exportBytes: Uint8Array): string {
  return createHash('sha256').update(exportBytes).update(`\n${BUSINESS_PARTNER_RULES_VERSION}`).digest('hex')
}

export interface BusinessPartnerRulesOutcome {
  /** Stops and report lines. A line has no name, phone, email, OIB, or note. */
  readonly lines: readonly ReportLine[]
  /**
   * The review list to store. Null when the returned list is stale or
   * invalid, so the verdicts already in it are left as they are.
   */
  readonly listBytes: Uint8Array | null
  /** Empty when any line is a stop. */
  readonly plan: ClientPartnerPlan
  /**
   * Raw phone, emails, and payment term of every sheet row. Empty when
   * the returned list is stale or invalid, so the caller keeps what it had.
   */
  readonly contacts: readonly BusinessPartnerContact[]
}

interface IndexedRow {
  readonly row: BusinessPartnerRow
  readonly rowId: number
  readonly hasBooking: boolean
}

type CellVerdict
  = | { readonly rowId: number, readonly kind: 'empty' }
    | { readonly rowId: number, readonly kind: 'out' }
    | { readonly rowId: number, readonly kind: 'partner' }
    | { readonly rowId: number, readonly kind: 'client' | 'both', readonly clientKind: ClientKind }
    | { readonly rowId: number, readonly kind: 'invalid' }

interface Decision {
  readonly client: ClientKind | null
  readonly partner: boolean
  /** True when the reviewer wrote "out". A blank cell on a row with no booking is false. */
  readonly explicitOut: boolean
}

/**
 * The resolved Clients and Partners, and the review list. `returned` is
 * the list file the reviewer sent back, or null when list mode has not
 * written one yet.
 */
export function resolveBusinessPartnerRules(input: {
  readonly bookings: readonly BookingRow[]
  readonly businessPartners: readonly BusinessPartnerRow[]
  readonly exportBytes: Uint8Array
  readonly returned: Uint8Array | null
}): BusinessPartnerRulesOutcome {
  const fingerprint = businessPartnerRulesFingerprint(input.exportBytes)
  const rows = orderedRows(input.businessPartners, bookedIds(input.bookings))
  const read = readVerdicts(input.returned, fingerprint, rows)
  if (!read.ok)
    return { lines: read.lines, listBytes: null, plan: emptyClientPartnerPlan(), contacts: [] }

  const decided = rows.map(row => ({ row, decision: decide(row, read.verdicts.get(row.rowId)) }))
  const contacts = rows.map(row => contactOf(row.row))
  const listBytes = writeBusinessPartnerReviewRows(fingerprint, decided.map(({ row, decision }) => reviewRow(
    row,
    fingerprint,
    read.verdicts.get(row.rowId),
    decision,
  )))
  const reports = reportLines(decided)
  const built = buildPlan(decided)
  if (!built.ok)
    return { lines: [...built.lines, ...reports], listBytes, plan: emptyClientPartnerPlan(), contacts }
  return { lines: reports, listBytes, plan: built.plan, contacts }
}

function bookedIds(bookings: readonly BookingRow[]): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const booking of bookings) {
    const id = trimmed(booking.partnerId)
    if (id !== null)
      ids.add(id)
  }
  return ids
}

/**
 * Row ids follow the normalised name, then the partner id, then the
 * original position. The same sheet in another order keeps the same ids.
 * The partner id is not written on the list.
 */
function orderedRows(businessPartners: readonly BusinessPartnerRow[], booked: ReadonlySet<string>): readonly IndexedRow[] {
  const indexed = businessPartners.map((row, index) => ({ row, index }))
  indexed.sort((left, right) => {
    const name = compareText(normaliseLegacyText(left.row.name), normaliseLegacyText(right.row.name))
    if (name !== 0)
      return name
    const id = compareText(left.row.partnerId, right.row.partnerId)
    if (id !== 0)
      return id
    return left.index - right.index
  })
  return indexed.map((entry, position) => ({
    row: entry.row,
    rowId: position + 1,
    hasBooking: booked.has(trimmed(entry.row.partnerId) ?? ''),
  }))
}

function decide(row: IndexedRow, verdict: CellVerdict | undefined): Decision {
  if (verdict === undefined || verdict.kind === 'empty') {
    return row.hasBooking
      ? { client: 'agency', partner: false, explicitOut: false }
      : { client: null, partner: false, explicitOut: false }
  }
  if (verdict.kind === 'out')
    return { client: null, partner: false, explicitOut: true }
  if (verdict.kind === 'partner')
    return { client: null, partner: true, explicitOut: false }
  if (verdict.kind !== 'client' && verdict.kind !== 'both')
    return { client: null, partner: false, explicitOut: false }
  return { client: verdict.clientKind, partner: verdict.kind === 'both', explicitOut: false }
}

function readVerdicts(
  returned: Uint8Array | null,
  fingerprint: string,
  rows: readonly IndexedRow[],
): { readonly ok: true, readonly verdicts: ReadonlyMap<number, CellVerdict> } | { readonly ok: false, readonly lines: readonly ReportLine[] } {
  if (returned === null)
    return { ok: true, verdicts: new Map() }
  const table = readBusinessPartnerReviewRows(returned)
  if (table === null || table.fingerprint !== fingerprint)
    return { ok: false, lines: [reviewMismatch()] }

  const known = new Set(rows.map(row => row.rowId))
  const verdicts = new Map<number, CellVerdict>()
  const invalid: number[] = []
  for (const record of table.rows) {
    const parsed = parseCell(record)
    if (parsed === null) {
      invalid.push(0)
      continue
    }
    if (verdicts.has(parsed.rowId) || !known.has(parsed.rowId) || parsed.kind === 'invalid')
      invalid.push(parsed.rowId)
    else
      verdicts.set(parsed.rowId, parsed)
  }
  const rowIds = [...new Set(invalid)].filter(rowId => rowId > 0).sort((left, right) => left - right)
  if (invalid.includes(0) && rowIds.length === 0)
    return { ok: false, lines: [reviewMismatch()] }
  if (rowIds.length > 0)
    return { ok: false, lines: rowIds.map(verdictInvalid) }
  return { ok: true, verdicts }
}

function parseCell(row: BusinessPartnerReviewRow): CellVerdict | null {
  if (!/^[1-9]\d*$/.test(row.rowId))
    return null
  const rowId = Number(row.rowId)
  const verdict = row.verdict.trim()
  const clientKind = row.clientKind.trim()
  if (verdict === '' && clientKind === '')
    return { rowId, kind: 'empty' }
  if (verdict === 'out' && clientKind === '')
    return { rowId, kind: 'out' }
  if (verdict === 'partner' && clientKind === '')
    return { rowId, kind: 'partner' }
  if ((verdict === 'client' || verdict === 'both') && isClientKind(clientKind))
    return { rowId, kind: verdict, clientKind }
  return { rowId, kind: 'invalid' }
}

function isClientKind(value: string): value is ClientKind {
  return (CLIENT_KINDS as readonly string[]).includes(value)
}

function reportLines(decided: readonly { readonly row: IndexedRow, readonly decision: Decision }[]): ReportLine[] {
  const lines: ReportLine[] = []
  for (const { row, decision } of decided) {
    if (decision.client === null && !decision.partner && !decision.explicitOut)
      lines.push(rowWithoutVerdict(row.rowId))
    else if (decision.client !== null && !writesBilling(decision.client, row.row))
      lines.push(clientWithoutBilling(row.rowId))
  }
  return lines
}

function buildPlan(
  decided: readonly { readonly row: IndexedRow, readonly decision: Decision }[],
): { readonly ok: true, readonly plan: ClientPartnerPlan } | { readonly ok: false, readonly lines: readonly ReportLine[] } {
  const clients: PlannedClient[] = []
  const partners: PlannedPartner[] = []
  const lines: ReportLine[] = []
  for (const { row, decision } of decided) {
    if (decision.client !== null)
      pushClient(row, decision.client, clients, lines)
    if (decision.partner)
      pushPartner(row, partners, lines)
  }
  if (lines.length > 0)
    return { ok: false, lines }
  return { ok: true, plan: { clients, partners } }
}

function pushClient(row: IndexedRow, kind: ClientKind, clients: PlannedClient[], lines: ReportLine[]): void {
  const name = trimmed(row.row.name) ?? ''
  const nameFault = clientNameError(name)
  if (nameFault !== null)
    lines.push(routeLimit('client', row.rowId, 'name', nameFault === 'empty' ? 'missing' : 'too-long'))
  const billing = writesBilling(kind, row.row) ? composedBilling(row.row) : null
  const billingLines = billing === null ? [] : billingFaults(row.rowId, billing)
  lines.push(...billingLines)
  const note = clientNote(row.row)
  const noteLines = note === null ? [] : noteFaults('client', row.rowId, note, CLIENT_NOTE_MAX_LENGTH)
  lines.push(...noteLines)
  if (nameFault !== null || billingLines.length > 0 || noteLines.length > 0)
    return
  let created: { name: string, kind: ClientKind }
  try {
    created = parseCreateClient({ name, kind })
  }
  catch {
    lines.push(unmatchedSchemaStop('client', row.rowId))
    return
  }
  const savedBilling = acceptBilling(row.rowId, billing, lines)
  const savedNote = acceptNote(row.rowId, note, lines)
  if (savedBilling === 'refused' || savedNote === 'refused')
    return
  clients.push({
    rowId: row.rowId,
    name: created.name,
    kind: created.kind,
    billing: savedBilling,
    note: savedNote,
  })
}

function pushPartner(row: IndexedRow, partners: PlannedPartner[], lines: ReportLine[]): void {
  const name = trimmed(row.row.name) ?? ''
  const nameFault = partnerNameFault(name)
  if (nameFault !== null)
    lines.push(routeLimit('partner', row.rowId, 'name', nameFault))
  const phone = trimmed(row.row.phone)
  const email = partnerEmail(row.row)
  const note = partnerNote(row.row)
  const phoneLines = phone === null ? [] : phoneFaults(row.rowId, phone)
  const emailLines = email === null ? [] : emailFaults(row.rowId, email)
  const noteLines = note === null ? [] : noteFaults('partner', row.rowId, note, PARTNER_NOTE_MAX_LENGTH)
  lines.push(...phoneLines, ...emailLines, ...noteLines)
  if (nameFault !== null || phoneLines.length > 0 || emailLines.length > 0 || noteLines.length > 0)
    return
  try {
    const created = parseCreatePartner({ name, phone, email, note })
    partners.push({
      rowId: row.rowId,
      name: created.name,
      phone: created.phone,
      email: created.email,
      note: created.note,
    })
  }
  catch {
    lines.push(unmatchedSchemaStop('partner', row.rowId))
  }
}

function writesBilling(kind: ClientKind, row: BusinessPartnerRow): boolean {
  return (kind === 'agency' || kind === 'hotel') && composedBilling(row) !== null
}

/**
 * The body an agency or a hotel would receive when the row is complete.
 * Null when a part is missing or the OIB fails the shared check. Length
 * is a later schema stop, not a reason to drop the billing.
 */
function composedBilling(row: BusinessPartnerRow): PlannedClientBilling | null {
  const legalName = trimmed(row.name)
  const street = trimmed(row.address)
  const postcode = trimmed(row.postcode)
  const town = trimmed(row.town)
  const oib = trimmed(row.taxId)
  if (legalName === null || street === null || postcode === null || town === null || oib === null)
    return null
  if (!isValidOib(oib))
    return null
  return {
    legalName,
    country: BILLING_OIB_COUNTRY,
    oib,
    vatId: null,
    address: `${street}, ${postcode}, ${town}`,
    guestNameOnInvoice: false,
  }
}

function billingFaults(rowId: number, billing: PlannedClientBilling): ReportLine[] {
  const lines: ReportLine[] = []
  const nameFault = clientNameError(billing.legalName)
  if (nameFault === 'empty')
    lines.push(routeLimit('client', rowId, 'legalName', 'missing'))
  else if (nameFault === 'too-long')
    lines.push(routeLimit('client', rowId, 'legalName', 'too-long'))
  const address = billing.address.trim()
  if (address.length === 0)
    lines.push(routeLimit('client', rowId, 'address', 'missing'))
  else if (address.length > BILLING_ADDRESS_MAX_LENGTH)
    lines.push(routeLimit('client', rowId, 'address', 'too-long'))
  if (!isValidOib(billing.oib))
    lines.push(routeLimit('client', rowId, 'oib', 'invalid'))
  return lines
}

function acceptBilling(
  rowId: number,
  billing: PlannedClientBilling | null,
  lines: ReportLine[],
): PlannedClientBilling | null | 'refused' {
  if (billing === null)
    return null
  try {
    const saved = parseClientBillingSave(billing)
    const before = lines.length
    if (saved.country !== BILLING_OIB_COUNTRY)
      lines.push(routeLimit('client', rowId, 'country', 'invalid'))
    if (saved.vatId !== null)
      lines.push(routeLimit('client', rowId, 'vatId', 'invalid'))
    if (saved.guestNameOnInvoice !== false)
      lines.push(routeLimit('client', rowId, 'guestNameOnInvoice', 'invalid'))
    if (saved.oib === null)
      lines.push(routeLimit('client', rowId, 'oib', 'missing'))
    if (lines.length > before || saved.oib === null)
      return 'refused'
    return {
      legalName: saved.legalName,
      country: BILLING_OIB_COUNTRY,
      oib: saved.oib,
      vatId: null,
      address: saved.address,
      guestNameOnInvoice: false,
    }
  }
  catch {
    const found = billingFaults(rowId, billing)
    lines.push(found[0] ?? unmatchedSchemaStop('client', rowId))
    return 'refused'
  }
}

function clientNote(row: BusinessPartnerRow): string | null {
  return labelledLines([
    [paymentLabel, paymentText(row.paymentTermDays)],
    [billingEmailLabel, presentRaw(row.billingEmail)],
    [phoneLabel, presentRaw(row.phone)],
  ])
}

function partnerNote(row: BusinessPartnerRow): string | null {
  return labelledLines([[paymentLabel, paymentText(row.paymentTermDays)]])
}

function labelledLines(pairs: readonly (readonly [string, string | null])[]): string | null {
  const lines = pairs.flatMap(([label, value]) => value === null ? [] : [`${label} ${value}`])
  return lines.length === 0 ? null : lines.join('\n')
}

function partnerEmail(row: BusinessPartnerRow): string | null {
  return trimmed(row.operationalEmails) ?? trimmed(row.billingEmail)
}

function paymentText(value: number | null): string | null {
  if (value === null || !Number.isFinite(value))
    return null
  return String(value)
}

function noteFaults(record: 'client' | 'partner', rowId: number, note: string, max: number): ReportLine[] {
  if (note.length > max)
    return [routeLimit(record, rowId, 'note', 'too-long')]
  return []
}

function phoneFaults(rowId: number, phone: string): ReportLine[] {
  if (driverPhoneSchema.safeParse(phone).success)
    return []
  const fault = phone.length > DRIVER_PHONE_MAX_LENGTH ? 'too-long' : 'invalid'
  return [routeLimit('partner', rowId, 'phone', fault)]
}

function emailFaults(rowId: number, email: string): ReportLine[] {
  if (driverEmailSchema.safeParse(email).success)
    return []
  const fault = email.length > DRIVER_EMAIL_MAX_LENGTH ? 'too-long' : 'invalid'
  return [routeLimit('partner', rowId, 'email', fault)]
}

function acceptNote(rowId: number, note: string | null, lines: ReportLine[]): string | null | 'refused' {
  if (note === null)
    return null
  try {
    return parseClientNoteSave({ note }).note
  }
  catch {
    lines.push(routeLimit('client', rowId, 'note', 'invalid'))
    return 'refused'
  }
}

/** A cell with text, unchanged. Whitespace alone is no value. */
function presentRaw(value: string | null): string | null {
  if (value === null || value.trim() === '')
    return null
  return value
}

function contactOf(row: BusinessPartnerRow): BusinessPartnerContact {
  return {
    sourceKey: row.partnerId,
    phone: row.phone ?? '',
    billingEmail: row.billingEmail ?? '',
    operationalEmail: row.operationalEmails ?? '',
    paymentTerm: paymentText(row.paymentTermDays) ?? '',
  }
}

function unmatchedSchemaStop(record: 'client' | 'partner', rowId: number): ReportLine {
  return parseReportLine({ class: 'stop', reason: 'route-limit', record, rowId, fault: 'invalid' })
}

function partnerNameFault(name: string): 'missing' | 'too-long' | null {
  const text = name.trim()
  if (text.length === 0)
    return 'missing'
  if (text.length > PARTNER_NAME_MAX_LENGTH)
    return 'too-long'
  return null
}

function reviewRow(
  row: IndexedRow,
  fingerprint: string,
  verdict: CellVerdict | undefined,
  decision: Decision,
): BusinessPartnerReviewRow {
  const shown = decision.client !== null && writesBilling(decision.client, row.row)
    ? composedBilling(row.row)
    : null
  const echoed = echoVerdict(verdict)
  return {
    rowId: String(row.rowId),
    fingerprint,
    name: trimmed(row.row.name) ?? '',
    legalName: shown?.legalName ?? '',
    country: shown === null ? '' : shown.country,
    address: shown?.address ?? '',
    oib: shown?.oib ?? '',
    vatId: '',
    guestNameOnInvoice: shown === null ? '' : 'off',
    verdict: echoed.verdict,
    clientKind: echoed.clientKind,
  }
}

function echoVerdict(verdict: CellVerdict | undefined): { readonly verdict: string, readonly clientKind: string } {
  if (verdict === undefined || verdict.kind === 'empty' || verdict.kind === 'invalid')
    return { verdict: '', clientKind: '' }
  if (verdict.kind === 'client' || verdict.kind === 'both')
    return { verdict: verdict.kind, clientKind: verdict.clientKind }
  return { verdict: verdict.kind, clientKind: '' }
}

function trimmed(value: string | null): string | null {
  if (value === null)
    return null
  const text = value.trim()
  return text === '' ? null : text
}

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

function rowWithoutVerdict(rowId: number): ReportLine {
  return parseReportLine({ class: 'report', reason: 'row-without-verdict', record: 'review-list', rowId })
}

function clientWithoutBilling(rowId: number): ReportLine {
  return parseReportLine({ class: 'report', reason: 'client-without-billing', record: 'client', rowId })
}

function routeLimit(
  record: 'client' | 'partner',
  rowId: number,
  field: 'name' | 'legalName' | 'country' | 'address' | 'oib' | 'vatId' | 'guestNameOnInvoice' | 'note' | 'phone' | 'email',
  fault: 'missing' | 'too-long' | 'invalid',
): ReportLine {
  return parseReportLine({ class: 'stop', reason: 'route-limit', record, rowId, field, fault })
}
