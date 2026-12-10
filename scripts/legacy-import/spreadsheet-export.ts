import type { CellValue } from 'read-excel-file/node'
import type { LegacyExportResult, RawCell, RawSheet } from './export-model'
import { Buffer } from 'node:buffer'
import readXlsxFile from 'read-excel-file/node'
import { parseLegacyExport, textCell } from './export-model'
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
 * A time-only serial is below 1. This library returns it as a Date on
 * 31 December 1899 UTC, not on 30 December (the spreadsheet epoch).
 * When that day has no seconds, the cell also carries `timeText` as
 * `HH:MM`, including 00:00. The shape reads that only for a text column.
 * A date column ignores it, so midnight stays the calendar date and any
 * other time on that day stays a stop. Seconds are not stored, so a
 * time with seconds stays a date with no calendar value and the clock
 * is not kept. A real calendar day has no `timeText`, so a text column
 * still rejects it.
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
  if (typeof cell === 'string')
    return textCell(cell)
  return { kind: 'other' }
}

/**
 * The day `read-excel-file` uses for a serial below 1. A calendar date
 * from this library starts on 1 January 1900. `month` is zero-based.
 */
const timeOnlyDay = { year: 1899, month: 11, day: 31 } as const

function dateCell(cell: Date): RawCell {
  if (Number.isNaN(cell.getTime()))
    return { kind: 'date', isoDate: null }
  const timeText = timeOnlyText(cell)
  const midnight = cell.getUTCHours() === 0
    && cell.getUTCMinutes() === 0
    && cell.getUTCSeconds() === 0
    && cell.getUTCMilliseconds() === 0
  if (!midnight)
    return dateResult(null, timeText)
  const month = String(cell.getUTCMonth() + 1).padStart(2, '0')
  const day = String(cell.getUTCDate()).padStart(2, '0')
  return dateResult(`${cell.getUTCFullYear()}-${month}-${day}`, timeText)
}

function dateResult(isoDate: string | null, timeText: string | undefined): RawCell {
  if (timeText === undefined)
    return { kind: 'date', isoDate }
  return { kind: 'date', isoDate, timeText }
}

/** `HH:MM` for a time-only cell with no seconds. Otherwise nothing, so seconds are not dropped. */
function timeOnlyText(cell: Date): string | undefined {
  const timeOnly = cell.getUTCFullYear() === timeOnlyDay.year
    && cell.getUTCMonth() === timeOnlyDay.month
    && cell.getUTCDate() === timeOnlyDay.day
  if (!timeOnly)
    return undefined
  if (cell.getUTCSeconds() !== 0 || cell.getUTCMilliseconds() !== 0)
    return undefined
  const hours = String(cell.getUTCHours()).padStart(2, '0')
  const minutes = String(cell.getUTCMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}
