import type { LegacyExportResult, RawCell, RawSheet } from './export-model'
import type { ExportRowCounts } from './export-row-counts'
import type { ExportColumn, LegacySheetName } from './export-shape'
import type { ReportLine } from './report'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isIsoDate, parseLegacyExport, textCell } from './export-model'
import { readExportRowCounts } from './export-row-counts'
import { bookerColumns, bookingColumns, businessPartnerColumns, legacySheetNames } from './export-shape'
import { exportShapeStop } from './report'

/**
 * The CSV fallback (ADR-0066) and the reader of the invented export.
 * The three sheets are `${sheet name}.csv`. Headers and row counts are
 * checked. The counts come from the staging set at run time.
 *
 * A spreadsheet saved by hand may use `,` or `;`. The header line decides:
 * a `;` outside quotes selects `;`, and otherwise the separator is `,`.
 * Decimal commas and `d.m.yyyy` dates are accepted because that is how
 * a Croatian spreadsheet writes a number and a date into CSV.
 */

const sheets = [
  { name: 'Klijenti' as const, columns: bookerColumns },
  { name: 'Rezervacije 2026' as const, columns: bookingColumns },
  { name: 'Poslovni partneri' as const, columns: businessPartnerColumns },
]

export function csvFileName(sheet: LegacySheetName): string {
  return `${sheet}.csv`
}

export function readCsvExportDirectory(input: {
  readonly csvDirectory: string
  readonly stagingDirectory: string
}): LegacyExportResult {
  const counts = readExportRowCounts(input.stagingDirectory)
  if (!counts.ok)
    return counts
  const files = {} as Record<LegacySheetName, string>
  const lines: ReportLine[] = []
  for (const name of legacySheetNames) {
    try {
      files[name] = readFileSync(join(input.csvDirectory, csvFileName(name)), 'utf8')
    }
    catch {
      lines.push(exportShapeStop({ sheet: name, fault: 'missing' }))
    }
  }
  if (lines.length > 0)
    return { ok: false, lines }
  return readCsvExport({ sheets: files, rowCounts: counts.counts })
}

export function readCsvExport(input: {
  readonly sheets: Readonly<Record<LegacySheetName, string>>
  readonly rowCounts: ExportRowCounts
}): LegacyExportResult {
  const rawSheets: RawSheet[] = []
  const lines: ReportLine[] = []
  for (const sheet of sheets) {
    const text = input.sheets[sheet.name]
    const parsed = parseCsvSheet(sheet.name, sheet.columns, text)
    if (!parsed.ok) {
      lines.push(...parsed.lines)
      continue
    }
    if (parsed.rows.length !== input.rowCounts[sheet.name])
      lines.push(exportShapeStop({ sheet: sheet.name, fault: 'invalid' }))
    rawSheets.push({ name: sheet.name, headers: parsed.headers, rows: parsed.rows })
  }
  if (rawSheets.length !== sheets.length)
    return { ok: false, lines }
  const model = parseLegacyExport(rawSheets)
  if (lines.length === 0)
    return model
  return { ok: false, lines: [...lines, ...(model.ok ? [] : model.lines)] }
}

function parseCsvSheet(
  name: LegacySheetName,
  columns: readonly ExportColumn[],
  text: string,
): { readonly ok: true, readonly headers: string[], readonly rows: RawCell[][] } | { readonly ok: false, readonly lines: ReportLine[] } {
  const source = text.replace(/^\uFEFF/, '')
  const delimiter = delimiterOf(source)
  const table = parseCsv(source, delimiter)
  if (table === null)
    return { ok: false, lines: [exportShapeStop({ sheet: name, fault: 'invalid' })] }
  const [headers = [], ...records] = table
  const rows = records.map(record => csvRow(columns, record))
  return { ok: true, headers, rows }
}

export function delimiterOf(text: string): ',' | ';' {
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

/**
 * RFC 4180. An unclosed quote is a failure and the text is dropped.
 * A trailing newline does not add a row.
 */
export function parseCsv(text: string, delimiter: string): string[][] | null {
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
      field += char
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

function csvRow(columns: readonly ExportColumn[], record: readonly string[]): RawCell[] {
  const width = Math.max(record.length, columns.length)
  const cells: RawCell[] = []
  for (let index = 0; index < width; index++) {
    const column = columns[index]
    // A cell past the header is a shape fault. Its text is not kept.
    if (column === undefined) {
      cells.push({ kind: 'other' })
      continue
    }
    cells.push(csvCell(column, record[index]))
  }
  return cells
}

function csvCell(column: ExportColumn, raw: string | undefined): RawCell {
  if (raw === undefined || raw === '')
    return { kind: 'empty' }
  if (column.kinds.length === 1 && column.kinds[0] === 'number') {
    const value = parseNumber(raw)
    return value === null ? { kind: 'text', text: raw } : { kind: 'number', value }
  }
  if (column.kinds.length === 1 && column.kinds[0] === 'date') {
    const isoDate = parseDate(raw)
    return isoDate === null ? { kind: 'text', text: raw } : { kind: 'date', isoDate }
  }
  return textCell(raw)
}

function parseNumber(raw: string): number | null {
  const text = raw.trim().replaceAll('\u00A0', '')
  if (/^-?\d+$/.test(text))
    return Number(text)
  if (/^-?\d+[.,]\d+$/.test(text))
    return Number(text.replace(',', '.'))
  if (/^-?\d{1,3}(?:\.\d{3})+,\d+$/.test(text))
    return Number(text.replaceAll('.', '').replace(',', '.'))
  return null
}

function parseDate(raw: string): string | null {
  const text = raw.trim()
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  const croatian = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text)
  const year = isoMatch?.[1] ?? croatian?.[3]
  const month = isoMatch?.[2] ?? croatian?.[2]
  const day = isoMatch?.[3] ?? croatian?.[1]
  if (year === undefined || month === undefined || day === undefined)
    return null
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  return isIsoDate(iso) ? iso : null
}
