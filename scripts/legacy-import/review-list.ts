/**
 * The Location review list (ADR-0066). A spreadsheet opens it: UTF-8
 * with a BOM, a header row, and comma-separated fields. A Croatian
 * spreadsheet may save the same table with `;`. Reading accepts either
 * separator. The separator is the first of `,` or `;` outside quotes.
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
    ...body.map(row => locationReviewColumns.map(column => csvField(cell(row, column))).join(',')),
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

function csvField(value: string): string {
  if (/[",\r\n]/.test(value))
    return `"${value.replaceAll('"', '""')}"`
  return value
}

/**
 * The same choice as the export CSV adapter. A `;` before the first line
 * break, outside quotes, means the spreadsheet re-saved the file.
 */
function delimiterOf(text: string): ',' | ';' {
  let inQuotes = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '"') {
      if (inQuotes && text[index + 1] === '"') {
        index++
        continue
      }
      inQuotes = !inQuotes
      continue
    }
    if (inQuotes)
      continue
    if (char === '\n' || char === '\r')
      return ','
    if (char === ';')
      return ';'
  }
  return ','
}

/** RFC 4180. An unclosed quote is a failure and the text is dropped. */
function parseCsv(text: string, delimiter: string): string[][] | null {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index++
          continue
        }
        inQuotes = false
        continue
      }
      field += char ?? ''
      continue
    }
    if (char === '"') {
      inQuotes = true
      continue
    }
    if (char === delimiter) {
      row.push(field)
      field = ''
      continue
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n')
        index++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      continue
    }
    field += char ?? ''
  }
  if (inQuotes)
    return null
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}
