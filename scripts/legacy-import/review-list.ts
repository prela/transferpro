import { delimiterOf, parseCsv } from './csv-export'

/**
 * The Location review list (ADR-0066). A spreadsheet opens it: UTF-8
 * with a BOM, a header row, and comma-separated fields. A Croatian
 * spreadsheet may save the same table with `;`. Reading uses the export
 * adapter's separator and parser.
 *
 * The fingerprint sits on every row, and on a carrier row when the list
 * has no question, so an empty list still has one. Display columns are
 * for the reviewer. Callers that apply a verdict must not read them.
 */

export const LOCATION_REVIEW_LIST = 'locations.csv'

/** Bump {@link LOCATION_RULES_VERSION} when this order changes. An old list is then stale. */
export const locationReviewColumns = [
  'row_id',
  'section',
  'fingerprint',
  'name',
  'address',
  'other_name',
  'other_address',
  'verdict',
  'surviving_name',
  'surviving_address',
  'place_name',
] as const

export interface LocationReviewRow {
  readonly rowId: string
  readonly section: string
  readonly fingerprint: string
  readonly name: string
  readonly address: string
  readonly otherName: string
  readonly otherAddress: string
  readonly verdict: string
  readonly survivingName: string
  readonly survivingAddress: string
  readonly placeName: string
}

const verdictColumns = ['row_id', 'fingerprint', 'verdict', 'surviving_name', 'surviving_address', 'place_name'] as const

export function writeLocationReviewRows(fingerprint: string, rows: readonly LocationReviewRow[]): Uint8Array {
  const body = rows.length > 0
    ? rows
    : [emptyReviewRow(fingerprint)]
  const lines = [
    locationReviewColumns.join(','),
    ...body.map(row => locationReviewColumns.map(column => reviewCsvField(cell(row, column))).join(',')),
  ]
  return new TextEncoder().encode(`\uFEFF${lines.join('\r\n')}\r\n`)
}

/**
 * The table, or null when it is not a location review list. The fingerprint
 * is the one value in that column. A row with no row id and no verdict is
 * the carrier and is not returned.
 */
export function readLocationReviewRows(bytes: Uint8Array): { readonly fingerprint: string, readonly rows: readonly LocationReviewRow[] } | null {
  const text = new TextDecoder().decode(bytes).replace(/^\uFEFF/, '')
  const table = parseCsv(text, delimiterOf(text))
  if (table === null || table.length === 0)
    return null
  const header = table[0] ?? []
  const index = new Map(header.map((name, position) => [name, position]))
  if (verdictColumns.some(column => !index.has(column)))
    return null

  const fingerprints: string[] = []
  const rows: LocationReviewRow[] = []
  for (const record of table.slice(1)) {
    if (record.every(field => field === ''))
      continue
    const row = rowFrom(record, index)
    if (row.fingerprint !== '')
      fingerprints.push(row.fingerprint)
    if (row.rowId === '' && row.verdict === '' && row.survivingName === '' && row.survivingAddress === '' && row.placeName === '')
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

function emptyReviewRow(fingerprint: string): LocationReviewRow {
  return {
    rowId: '',
    section: 'fingerprint',
    fingerprint,
    name: '',
    address: '',
    otherName: '',
    otherAddress: '',
    verdict: '',
    survivingName: '',
    survivingAddress: '',
    placeName: '',
  }
}

function cell(row: LocationReviewRow, column: (typeof locationReviewColumns)[number]): string {
  if (column === 'row_id')
    return row.rowId
  if (column === 'section')
    return row.section
  if (column === 'fingerprint')
    return row.fingerprint
  if (column === 'name')
    return row.name
  if (column === 'address')
    return row.address
  if (column === 'other_name')
    return row.otherName
  if (column === 'other_address')
    return row.otherAddress
  if (column === 'verdict')
    return row.verdict
  if (column === 'surviving_name')
    return row.survivingName
  if (column === 'surviving_address')
    return row.survivingAddress
  return row.placeName
}

function rowFrom(record: readonly string[], index: ReadonlyMap<string, number>): LocationReviewRow {
  const at = (column: string) => {
    const position = index.get(column)
    return position === undefined ? '' : (record[position] ?? '')
  }
  return {
    rowId: at('row_id'),
    section: at('section'),
    fingerprint: at('fingerprint'),
    name: at('name'),
    address: at('address'),
    otherName: at('other_name'),
    otherAddress: at('other_address'),
    verdict: at('verdict'),
    survivingName: at('surviving_name'),
    survivingAddress: at('surviving_address'),
    placeName: at('place_name'),
  }
}

/** A cell a spreadsheet will not treat as a formula. Shared with the business-partner list. */
export function reviewCsvField(value: string): string {
  // A spreadsheet treats a leading = + - @ tab or CR as a formula.
  // The quote is added before the normal quoting, so the cell stays text.
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  if (/[",\r\n]/.test(text))
    return `"${text.replaceAll('"', '""')}"`
  return text
}
