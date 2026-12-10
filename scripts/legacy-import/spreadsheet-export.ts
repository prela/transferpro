import type { CellValue } from 'read-excel-file/node'
import type { LegacyExportResult, RawCell, RawSheet } from './export-model'
import { Buffer } from 'node:buffer'
import readXlsxFile from 'read-excel-file/node'
import { parseLegacyExport } from './export-model'
import { exportShapeStop } from './report'

/**
 * The workbook adapter. `read-excel-file` is the reader that passed the
 * release-age gate, the trust policy, and the audit with no new
 * exception (ADR-0066). It only reads. The registry release of SheetJS
 * (`xlsx` 0.18.5) stays out: the fixes for its high advisories are still
 * not published on the registry.
 *
 * A date cell is kept only when its UTC time is midnight, which is how
 * the library returns a date-only cell. Any other instant is a shape
 * stop, and the instant itself is not kept.
 *
 * One file, on the operator's machine. A worker thread adds nothing.
 */
export async function readSpreadsheetExport(bytes: Uint8Array): Promise<LegacyExportResult> {
  let sheets: { readonly sheet: string, readonly data: readonly (readonly (CellValue | null)[])[] }[]
  try {
    sheets = await readXlsxFile(Buffer.from(bytes), { worker: false })
  }
  catch {
    return { ok: false, lines: [exportShapeStop({ fault: 'invalid' })] }
  }
  const raw: RawSheet[] = sheets.map(sheet => ({
    name: sheet.sheet,
    headers: (sheet.data[0] ?? []).map(headerText),
    rows: sheet.data.slice(1).map(row => row.map(toRawCell)),
  }))
  return parseLegacyExport(raw)
}

function headerText(cell: CellValue | null): string {
  return typeof cell === 'string' ? cell : ''
}

function toRawCell(cell: CellValue | null | undefined): RawCell {
  if (cell === null || cell === undefined)
    return { kind: 'empty' }
  if (typeof cell === 'number')
    return { kind: 'number', value: cell }
  if (typeof cell === 'boolean')
    return { kind: 'other' }
  if (cell instanceof Date)
    return dateCell(cell)
  if (typeof cell === 'string') {
    const text = cell.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
    return text.includes('\n') ? { kind: 'multiline', text } : { kind: 'text', text }
  }
  return { kind: 'other' }
}

function dateCell(cell: Date): RawCell {
  if (Number.isNaN(cell.getTime()))
    return { kind: 'date', isoDate: null }
  const midnight = cell.getUTCHours() === 0
    && cell.getUTCMinutes() === 0
    && cell.getUTCSeconds() === 0
    && cell.getUTCMilliseconds() === 0
  if (!midnight)
    return { kind: 'date', isoDate: null }
  const month = String(cell.getUTCMonth() + 1).padStart(2, '0')
  const day = String(cell.getUTCDate()).padStart(2, '0')
  return { kind: 'date', isoDate: `${cell.getUTCFullYear()}-${month}-${day}` }
}
