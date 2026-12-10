import type { ExportColumn, ExportShapeField, LegacySheetName } from './export-shape'
import type { ReportLine } from './report'
import { bookerColumns, bookingColumns, businessPartnerColumns, exportShapeFields, legacySheetNames } from './export-shape'
import { exportShapeStop } from './report'

/**
 * One cell after an adapter has kept its kind. A date that is not
 * midnight has `isoDate: null`: the calendar value is dropped here, so a
 * later stop cannot repeat it. `other` is a kind the shape does not have,
 * such as a boolean.
 */
export type RawCell
  = | { readonly kind: 'empty' }
    | { readonly kind: 'text', readonly text: string }
    | { readonly kind: 'multiline', readonly text: string }
    | { readonly kind: 'number', readonly value: number }
    | { readonly kind: 'date', readonly isoDate: string | null }
    | { readonly kind: 'other' }

export interface RawSheet {
  readonly name: string
  readonly headers: readonly string[]
  readonly rows: readonly (readonly RawCell[])[]
}

type ValueForKinds<Kinds extends readonly string[]> = Kinds['length'] extends 0
  ? null
  : 'number' extends Kinds[number] ? number : string

type RowOf<Columns extends readonly ExportColumn[]> = {
  [Column in Columns[number] as Column['property']]: Column['required'] extends true
    ? ValueForKinds<Column['kinds']>
    : ValueForKinds<Column['kinds']> | null
}

export type BookerRow = RowOf<typeof bookerColumns>
export type BookingRow = RowOf<typeof bookingColumns>
export type BusinessPartnerRow = RowOf<typeof businessPartnerColumns>

export interface LegacyExport {
  readonly bookers: readonly BookerRow[]
  readonly bookings: readonly BookingRow[]
  readonly businessPartners: readonly BusinessPartnerRow[]
}

export type LegacyExportResult
  = | { readonly ok: true, readonly export: LegacyExport }
    | { readonly ok: false, readonly lines: readonly ReportLine[] }

type BuiltRow = Record<string, string | number | null>

/**
 * Turn the three sheets into typed rows. A header or a cell that does
 * not match the shape is a stop. The lines name the sheet, the expected
 * header, and the kind of fault. They do not carry the cell.
 */
export function parseLegacyExport(sheets: readonly RawSheet[]): LegacyExportResult {
  const byName = new Map<string, RawSheet[]>()
  for (const sheet of sheets) {
    const found = byName.get(sheet.name) ?? []
    found.push(sheet)
    byName.set(sheet.name, found)
  }

  const lines: ReportLine[] = []
  const bookers = readNamedSheet('Klijenti', bookerColumns, byName, lines)
  const bookings = readNamedSheet('Rezervacije 2026', bookingColumns, byName, lines)
  const businessPartners = readNamedSheet('Poslovni partneri', businessPartnerColumns, byName, lines)

  const known = new Set<string>(legacySheetNames)
  if ([...byName.keys()].some(name => !known.has(name)))
    lines.push(exportShapeStop({ fault: 'invalid' }))

  if (lines.length > 0)
    return { ok: false, lines }
  return {
    ok: true,
    export: {
      bookers: bookers as BookerRow[],
      bookings: bookings as BookingRow[],
      businessPartners: businessPartners as BusinessPartnerRow[],
    },
  }
}

function readNamedSheet(
  name: LegacySheetName,
  columns: readonly ExportColumn[],
  byName: ReadonlyMap<string, readonly RawSheet[]>,
  lines: ReportLine[],
): BuiltRow[] {
  const found = byName.get(name) ?? []
  if (found.length === 0) {
    lines.push(exportShapeStop({ sheet: name, fault: 'missing' }))
    return []
  }
  if (found.length > 1) {
    lines.push(exportShapeStop({ sheet: name, fault: 'invalid' }))
    return []
  }
  const sheet = found[0]
  if (sheet === undefined)
    return []
  return readSheet(name, columns, sheet, lines)
}

function readSheet(
  name: LegacySheetName,
  columns: readonly ExportColumn[],
  sheet: RawSheet,
  lines: ReportLine[],
): BuiltRow[] {
  const before = lines.length
  for (let index = 0; index < columns.length; index++) {
    const column = columns[index]
    if (column === undefined)
      continue
    const header = sheet.headers[index]
    if (header === undefined)
      lines.push(stopFor(name, column.header, 'missing'))
    else if (header !== column.header)
      lines.push(stopFor(name, column.header, 'invalid'))
  }
  if (sheet.headers.length > columns.length)
    lines.push(exportShapeStop({ sheet: name, fault: 'invalid' }))
  if (lines.length > before)
    return []

  const rows: BuiltRow[] = []
  for (let rowIndex = 0; rowIndex < sheet.rows.length; rowIndex++) {
    const rawRow = sheet.rows[rowIndex] ?? []
    const rowId = rowIndex + 1
    if (rawRow.length > columns.length)
      lines.push(exportShapeStop({ sheet: name, fault: 'invalid', rowId }))
    const row: BuiltRow = {}
    for (let index = 0; index < columns.length; index++) {
      const column = columns[index]
      if (column === undefined)
        continue
      const cell = rawRow[index] ?? { kind: 'empty' as const }
      row[column.property] = cellValue(name, column, cell, rowId, lines)
    }
    rows.push(row)
  }
  return rows
}

/** A column header is one of the closed names. Anything else is not named. */
function headerField(header: string): ExportShapeField | undefined {
  return exportShapeFields.find(field => field === header)
}

function cellValue(
  name: LegacySheetName,
  column: ExportColumn,
  cell: RawCell,
  rowId: number,
  lines: ReportLine[],
): string | number | null {
  if (cell.kind === 'empty' || (cell.kind === 'text' && cell.text === '')) {
    if (column.required)
      lines.push(stopFor(name, column.header, 'missing', rowId))
    return null
  }
  if (!kindAccepted(column, cell)) {
    lines.push(stopFor(name, column.header, 'invalid', rowId))
    return null
  }
  if (cell.kind === 'number')
    return cell.value
  if (cell.kind === 'date')
    return cell.isoDate
  if (cell.kind === 'text' || cell.kind === 'multiline')
    return cell.text
  return null
}

function stopFor(
  name: LegacySheetName,
  header: string,
  fault: 'missing' | 'invalid',
  rowId?: number,
): ReportLine {
  const field = headerField(header)
  return exportShapeStop({
    sheet: name,
    fault,
    ...(field === undefined ? {} : { field }),
    ...(rowId === undefined ? {} : { rowId }),
  })
}

function kindAccepted(column: ExportColumn, cell: RawCell): boolean {
  if (cell.kind === 'number')
    return column.kinds.includes('number') && Number.isFinite(cell.value)
  if (cell.kind === 'date')
    return column.kinds.includes('date') && cell.isoDate !== null && isIsoDate(cell.isoDate)
  if (cell.kind === 'multiline')
    return column.kinds.includes('multiline')
  if (cell.kind === 'text') {
    const broken = cell.text.includes('\n') || cell.text.includes('\r')
    if (broken)
      return column.kinds.includes('multiline')
    return column.kinds.includes('text') || column.kinds.includes('multiline')
  }
  return false
}

function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null)
    return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}
