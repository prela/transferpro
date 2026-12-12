import type { AirportConfig } from './airport-config'
import type { BookerRow, BookingRow, BusinessPartnerRow, LegacyExport } from './export-model'
import type { ExportColumn } from './export-shape'
import type { ReportLine } from './report'
import { readCsvPack, writeCsvPack } from './csv-export'
import { bookerColumns, bookingColumns, businessPartnerColumns } from './export-shape'
import { normaliseLegacyText } from './normalise'
import { exportShapeStop, parseReportLine } from './report'

/**
 * The invented export (ADR-0067). One source value becomes one invented
 * value everywhere. Free text is keyed by the owner-accepted normaliser,
 * the same one the location rules use, so two spellings of one place stay
 * one invented value and the rehearsal still exercises the merge.
 *
 * Carried over, unchanged: the headers (the CSV writer emits the reviewed
 * ones), a column whose cells are a fixed set of codes, and a fixed value
 * the location rules depend on. That value is an airport spelling from the
 * operator's list, and only in the origin and the destination. Numbers and
 * dates are invented.
 * A clock stays `HH:MM` and is invented too, so the cell quirk survives.
 *
 * Free text and identifying cells are compared with the source. A match,
 * or a token search that cannot avoid the source, is a stop. The pack is
 * not returned, so the caller writes nothing.
 */

const CODE_PROPERTIES = new Set([
  'status',
  'systemStatus',
  'active',
  'sourceType',
  'country',
  'bookingSource',
])

/** Thirty-two tries, then stop. A real cell is not thirty-two consecutive invented tokens. */
const TOKEN_TRIES = 32
const NUMBER_TRIES = 10_000
const DATE_TRIES = 10_000
const CLOCK_MINUTES = 24 * 60
const CLOCK = /^\d{2}:\d{2}$/

type CellValue = string | number | null
type CellRow = Record<string, CellValue>

interface InventState {
  readonly forbidden: ReadonlySet<string>
  readonly sourceNumbers: ReadonlySet<number>
  readonly sourceDates: ReadonlySet<string>
  readonly sourceClocks: ReadonlySet<string>
  readonly text: Map<string, string>
  readonly numbers: Map<number, number>
  readonly dates: Map<string, string>
  readonly clocks: Map<string, string>
  readonly usedText: Set<string>
  readonly usedNumbers: Set<number>
  readonly usedDates: Set<string>
  readonly usedClocks: Set<string>
  nextToken: number
  nextNumber: number
  nextDate: string
  nextClock: number
  failed: boolean
}

export type InventedExport
  = | { readonly ok: true, readonly pack: Uint8Array }
    | { readonly ok: false, readonly lines: readonly ReportLine[] }

export function inventLegacyExport(source: LegacyExport, airports: AirportConfig): InventedExport {
  // The same normalised set the location rules match on, so a spelling the
  // rehearsal keeps is still the airport when list runs on this export.
  const labels = new Set(airports.spellings.map(normaliseLegacyText))
  const state = collect(source, labels)
  const invented: LegacyExport = {
    bookers: inventSheet<BookerRow>(bookerColumns, source.bookers, state, labels),
    bookings: inventSheet<BookingRow>(bookingColumns, source.bookings, state, labels),
    businessPartners: inventSheet<BusinessPartnerRow>(businessPartnerColumns, source.businessPartners, state, labels),
  }
  if (leaked(invented, state, labels))
    return { ok: false, lines: [matchedStop()] }
  const pack = writeCsvPack(invented)
  const read = readCsvPack(pack)
  if (read === null || !read.ok)
    return { ok: false, lines: read === null ? [exportShapeStop({ fault: 'invalid' })] : read.lines }
  return { ok: true, pack }
}

function matchedStop(): ReportLine {
  return parseReportLine({
    class: 'stop',
    reason: 'invented-value-matched',
    record: 'archive',
  })
}

const sheetColumns = [
  { key: 'bookers', columns: bookerColumns },
  { key: 'bookings', columns: bookingColumns },
  { key: 'businessPartners', columns: businessPartnerColumns },
] as const

function collect(source: LegacyExport, labels: ReadonlySet<string>): InventState {
  const forbidden = new Set<string>()
  const sourceNumbers = new Set<number>()
  const sourceDates = new Set<string>()
  const sourceClocks = new Set<string>()
  visit(source, (column, value) => {
    if (typeof value === 'number' && roleOf(column) === 'number')
      sourceNumbers.add(value)
    if (typeof value !== 'string')
      return
    if (roleOf(column) === 'date')
      sourceDates.add(value)
    if (roleOf(column) === 'clock' && CLOCK.test(value))
      sourceClocks.add(value)
    if (!identifying(column, value, labels))
      return
    for (const piece of pieces(column, value)) {
      if (piece.length > 0)
        forbidden.add(piece)
      const key = normaliseLegacyText(piece)
      if (key.length > 0)
        forbidden.add(key)
    }
  })
  return {
    forbidden,
    sourceNumbers,
    sourceDates,
    sourceClocks,
    text: new Map(),
    numbers: new Map(),
    dates: new Map(),
    clocks: new Map(),
    usedText: new Set(),
    usedNumbers: new Set(),
    usedDates: new Set(),
    usedClocks: new Set(),
    nextToken: 1,
    nextNumber: 1,
    nextDate: '2000-01-01',
    nextClock: 0,
    failed: false,
  }
}

function inventSheet<Row extends CellRow>(
  columns: readonly ExportColumn[],
  rows: readonly Row[],
  state: InventState,
  labels: ReadonlySet<string>,
): Row[] {
  return rows.map((row) => {
    const next = { ...row }
    for (const column of columns)
      next[column.property as keyof Row] = inventValue(column, cellOf(row, column.property), state, labels) as Row[keyof Row]
    return next
  })
}

function visit(
  source: LegacyExport,
  call: (column: ExportColumn, value: CellValue) => void,
): void {
  for (const sheet of sheetColumns) {
    for (const row of source[sheet.key]) {
      for (const column of sheet.columns)
        call(column, cellOf(row, column.property))
    }
  }
}

function leaked(invented: LegacyExport, state: InventState, labels: ReadonlySet<string>): boolean {
  if (state.failed)
    return true
  let match = false
  visit(invented, (column, value) => {
    if (typeof value !== 'string' || !identifying(column, value, labels))
      return
    for (const piece of pieces(column, value)) {
      if (piece.length > 0 && blocked(piece, state))
        match = true
    }
  })
  return match
}

type Role = 'empty' | 'code' | 'number' | 'date' | 'clock' | 'text'

function roleOf(column: ExportColumn): Role {
  if (column.kinds.length === 0)
    return 'empty'
  if (column.kinds.length === 1 && column.kinds[0] === 'number')
    return 'number'
  if (column.kinds.length === 1 && column.kinds[0] === 'date')
    return 'date'
  if (CODE_PROPERTIES.has(column.property))
    return 'code'
  if (column.property === 'bookingTime')
    return 'clock'
  return 'text'
}

function carriedPlace(column: ExportColumn, value: string, labels: ReadonlySet<string>): boolean {
  if (column.property !== 'origin' && column.property !== 'destination')
    return false
  return labels.has(normaliseLegacyText(value))
}

function identifying(column: ExportColumn, value: string, labels: ReadonlySet<string>): boolean {
  if (roleOf(column) === 'clock' && CLOCK.test(value))
    return false
  if (roleOf(column) !== 'text')
    return false
  return !carriedPlace(column, value, labels)
}

/**
 * Other names are one cell of several names. A line break is one cell of
 * several lines. Each piece is its own source value, and the separator stays.
 */
function pieces(column: ExportColumn, value: string): readonly string[] {
  if (column.property === 'otherNames')
    return value.split(' | ')
  if (value.includes('\n'))
    return value.split('\n')
  return [value]
}

function inventValue(column: ExportColumn, value: CellValue, state: InventState, labels: ReadonlySet<string>): CellValue {
  if (value === null || state.failed)
    return value
  const role = roleOf(column)
  if (role === 'empty')
    return null
  if (role === 'code')
    return value
  if (role === 'number' && typeof value === 'number')
    return inventNumber(value, state)
  if (role === 'date' && typeof value === 'string')
    return inventDate(value, state)
  if (typeof value !== 'string')
    return value
  if (role === 'clock' && CLOCK.test(value))
    return inventClock(value, state)
  if (carriedPlace(column, value, labels))
    return value
  return inventProse(column, value, state)
}

function inventProse(column: ExportColumn, value: string, state: InventState): string {
  const parts = pieces(column, value)
  if (parts.length === 1 && parts[0] === value)
    return inventPiece(value, state)
  const separator = column.property === 'otherNames' ? ' | ' : '\n'
  return parts.map(part => part.length === 0 ? '' : inventPiece(part, state)).join(separator)
}

function inventPiece(value: string, state: InventState): string {
  const key = normaliseLegacyText(value)
  const known = state.text.get(key)
  if (known !== undefined)
    return known
  const token = firstAllowed(TOKEN_TRIES, () => {
    const next = `inv-${state.nextToken}`
    state.nextToken += 1
    return next
  }, candidate => !blocked(candidate, state) && !state.usedText.has(candidate))
  if (token === null) {
    state.failed = true
    return ''
  }
  state.text.set(key, token)
  state.usedText.add(token)
  return token
}

function inventNumber(value: number, state: InventState): number {
  const known = state.numbers.get(value)
  if (known !== undefined)
    return known
  const invented = firstAllowed(NUMBER_TRIES, () => {
    const next = state.nextNumber
    state.nextNumber += 1
    return next
  }, candidate => !state.sourceNumbers.has(candidate)
    && !blocked(String(candidate), state)
    && !state.usedNumbers.has(candidate))
  if (invented === null) {
    state.failed = true
    return value
  }
  state.numbers.set(value, invented)
  state.usedNumbers.add(invented)
  return invented
}

function inventDate(value: string, state: InventState): string {
  const known = state.dates.get(value)
  if (known !== undefined)
    return known
  const invented = firstAllowed(DATE_TRIES, () => {
    const next = state.nextDate
    state.nextDate = addDays(next, 1)
    return next
  }, candidate => !state.sourceDates.has(candidate)
    && !blocked(candidate, state)
    && !state.usedDates.has(candidate))
  if (invented === null) {
    state.failed = true
    return value
  }
  state.dates.set(value, invented)
  state.usedDates.add(invented)
  return invented
}

function inventClock(value: string, state: InventState): string {
  const known = state.clocks.get(value)
  if (known !== undefined)
    return known
  const invented = firstAllowed(CLOCK_MINUTES, () => {
    const next = clockAt(state.nextClock)
    state.nextClock += 1
    return next
  }, candidate => !state.sourceClocks.has(candidate)
    && !blocked(candidate, state)
    && !state.usedClocks.has(candidate))
  if (invented === null) {
    state.failed = true
    return value
  }
  state.clocks.set(value, invented)
  state.usedClocks.add(invented)
  return invented
}

/** A raw source cell and the same cell after the location normaliser. */
function blocked(value: string, state: InventState): boolean {
  if (state.forbidden.has(value))
    return true
  const key = normaliseLegacyText(value)
  return key.length > 0 && state.forbidden.has(key)
}

function firstAllowed<T>(attempts: number, pull: () => T, allowed: (value: T) => boolean): T | null {
  for (let index = 0; index < attempts; index++) {
    const value = pull()
    if (allowed(value))
      return value
  }
  return null
}

function addDays(iso: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  const year = Number(match?.[1] ?? '2000')
  const month = Number(match?.[2] ?? '1')
  const day = Number(match?.[3] ?? '1')
  const date = new Date(Date.UTC(year, month - 1, day + days))
  const monthText = String(date.getUTCMonth() + 1).padStart(2, '0')
  const dayText = String(date.getUTCDate()).padStart(2, '0')
  return `${date.getUTCFullYear()}-${monthText}-${dayText}`
}

function clockAt(index: number): string {
  const minutes = index % CLOCK_MINUTES
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`
}

function cellOf(row: object, property: string): CellValue {
  if (!Object.hasOwn(row, property))
    return null
  const value = (row as Record<string, unknown>)[property]
  if (typeof value === 'string' || typeof value === 'number')
    return value
  return null
}
