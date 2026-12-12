import { delimiterOf, parseCsv } from './csv-export'
import { reviewCsvField } from './review-list'

/**
 * The business-partner review list (ADR-0066). Same spreadsheet shape as
 * the Location list: UTF-8 with a BOM, a header, and comma-separated
 * fields. A Croatian spreadsheet may save the table with `;`. Reading
 * uses the export adapter's separator and parser.
 *
 * The fingerprint sits on every row, and on a carrier row when the sheet
 * has no row, so an empty list still has one. Display columns are for
 * the reviewer. Callers that apply a verdict must not read them. The
 * list holds no phone and no email.
 */

export const BUSINESS_PARTNER_REVIEW_LIST = 'business-partners.csv'

/** Bump the rules version when this order changes. An old list is then stale. */
export const businessPartnerReviewColumns = [
  'row_id',
  'fingerprint',
  'name',
  'legal_name',
  'country',
  'address',
  'oib',
  'vat_id',
  'guest_name_on_invoice',
  'verdict',
  'client_kind',
] as const

export interface BusinessPartnerReviewRow {
  readonly rowId: string
  readonly fingerprint: string
  readonly name: string
  readonly legalName: string
  readonly country: string
  readonly address: string
  readonly oib: string
  readonly vatId: string
  readonly guestNameOnInvoice: string
  readonly verdict: string
  readonly clientKind: string
}

const verdictColumns = ['row_id', 'fingerprint', 'verdict', 'client_kind'] as const

export function writeBusinessPartnerReviewRows(fingerprint: string, rows: readonly BusinessPartnerReviewRow[]): Uint8Array {
  const body = rows.length > 0
    ? rows
    : [emptyReviewRow(fingerprint)]
  const lines = [
    businessPartnerReviewColumns.join(','),
    ...body.map(row => businessPartnerReviewColumns.map(column => reviewCsvField(cell(row, column))).join(',')),
  ]
  return new TextEncoder().encode(`\uFEFF${lines.join('\r\n')}\r\n`)
}

/**
 * The table, or null when it is not a business-partner review list. The
 * fingerprint is the one value in that column. A row with no row id and
 * no verdict is the carrier and is not returned.
 */
export function readBusinessPartnerReviewRows(bytes: Uint8Array): { readonly fingerprint: string, readonly rows: readonly BusinessPartnerReviewRow[] } | null {
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '')
  const table = parseCsv(text, delimiterOf(text))
  if (table === null || table.length === 0)
    return null
  const header = table[0] ?? []
  const index = new Map(header.map((name, position) => [name, position]))
  if (verdictColumns.some(column => !index.has(column)))
    return null

  const fingerprints: string[] = []
  const rows: BusinessPartnerReviewRow[] = []
  for (const record of table.slice(1)) {
    if (record.every(field => field === ''))
      continue
    const row = rowFrom(record, index)
    if (row.fingerprint !== '')
      fingerprints.push(row.fingerprint)
    if (row.rowId === '' && row.verdict === '' && row.clientKind === '')
      continue
    if (row.rowId === '')
      return null
    rows.push(row)
  }
  const fingerprint = fingerprints[0]
  if (fingerprint === undefined || fingerprints.some(value => value !== fingerprint))
    return null
  return { fingerprint, rows }
}

function emptyReviewRow(fingerprint: string): BusinessPartnerReviewRow {
  return {
    rowId: '',
    fingerprint,
    name: '',
    legalName: '',
    country: '',
    address: '',
    oib: '',
    vatId: '',
    guestNameOnInvoice: '',
    verdict: '',
    clientKind: '',
  }
}

function cell(row: BusinessPartnerReviewRow, column: (typeof businessPartnerReviewColumns)[number]): string {
  const values = {
    row_id: row.rowId,
    fingerprint: row.fingerprint,
    name: row.name,
    legal_name: row.legalName,
    country: row.country,
    address: row.address,
    oib: row.oib,
    vat_id: row.vatId,
    guest_name_on_invoice: row.guestNameOnInvoice,
    verdict: row.verdict,
    client_kind: row.clientKind,
  } satisfies Record<(typeof businessPartnerReviewColumns)[number], string>
  return values[column]
}

function rowFrom(record: readonly string[], index: ReadonlyMap<string, number>): BusinessPartnerReviewRow {
  const at = (column: string) => {
    const position = index.get(column)
    return position === undefined ? '' : (record[position] ?? '')
  }
  return {
    rowId: at('row_id'),
    fingerprint: at('fingerprint'),
    name: at('name'),
    legalName: at('legal_name'),
    country: at('country'),
    address: at('address'),
    oib: at('oib'),
    vatId: at('vat_id'),
    guestNameOnInvoice: at('guest_name_on_invoice'),
    verdict: at('verdict'),
    clientKind: at('client_kind'),
  }
}
