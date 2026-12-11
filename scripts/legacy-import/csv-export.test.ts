import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { csvFileName, readCsvExport, readCsvExportDirectory, readStoredExport, writeCsvPack } from './csv-export'
import { EXPORT_ROW_COUNTS_FILE } from './export-row-counts'
import { bookerColumns, bookingColumns, businessPartnerColumns } from './export-shape'

const secret = 'SECRET-CELL'

const counts = {
  'Klijenti': 1,
  'Rezervacije 2026': 1,
  'Poslovni partneri': 1,
} as const

it('reads three invented CSV sheets and the staging row counts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-csv-'))
  const staging = mkdtempSync(join(tmpdir(), 'legacy-counts-'))
  try {
    writeFileSync(join(staging, EXPORT_ROW_COUNTS_FILE), JSON.stringify(counts))
    writeFileSync(join(directory, csvFileName('Klijenti')), csv(bookerColumns.map(column => column.header), [blank(bookerColumns.length)], ','))
    writeFileSync(join(directory, csvFileName('Rezervacije 2026')), bookingCsv(';'))
    writeFileSync(join(directory, csvFileName('Poslovni partneri')), partnerCsv(','))
    expect(EXPORT_ROW_COUNTS_FILE).toBe('export-row-counts.json')
    expect(csvFileName('Rezervacije 2026')).toBe('Rezervacije 2026.csv')

    const parsed = readCsvExportDirectory({ csvDirectory: directory, stagingDirectory: staging })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok)
      return
    expect(parsed.export.bookings).toHaveLength(1)
    expect(parsed.export.bookings[0]).toMatchObject({
      bookingDate: '2026-06-15',
      origin: 'North Field',
      destination: 'South Town',
      guest: null,
      passengers: 2,
      priceEur: 1234.5,
      stops: 'Stop A\nStop B',
      address: 'Harbour Street, 4',
    })
    expect(parsed.export.businessPartners[0]).toMatchObject({ name: 'North Agency', partnerId: 'partner-1' })
    expect(parsed.export.bookers[0]).toMatchObject({ name: null })
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
    rmSync(staging, { recursive: true, force: true })
  }
})

it('reads a csv pack, and a workbook header is not a pack', async () => {
  const empty = { bookers: [], bookings: [], businessPartners: [] }
  const packed = writeCsvPack(empty)
  await expect(readStoredExport(packed)).resolves.toEqual({ ok: true, export: empty })
  const spreadsheet = await readStoredExport(Uint8Array.from([0x50, 0x4B, 0x03, 0x04]))
  expect(spreadsheet.ok).toBe(false)
  expect(JSON.stringify(spreadsheet)).not.toContain('PK')
})

it('stops when the row count or the headers do not match, and does not repeat a cell', () => {
  const counted = readCsvExport({
    sheets: files(),
    rowCounts: { ...counts, 'Rezervacije 2026': 2 },
  })
  expect(counted.ok).toBe(false)
  if (!counted.ok) {
    expect(counted.lines).toContainEqual({
      class: 'stop',
      reason: 'export-shape',
      record: 'review-list',
      sheet: 'Rezervacije 2026',
      fault: 'invalid',
    })
  }

  const headers = files()
  headers['Rezervacije 2026'] = `${secret};other\n${secret};x\n`
  const shifted = readCsvExport({ sheets: headers, rowCounts: counts })
  expect(shifted.ok).toBe(false)
  if (!shifted.ok)
    expect(JSON.stringify(shifted.lines)).not.toContain(secret)

  const wide = files()
  wide['Poslovni partneri'] = `${wide['Poslovni partneri'].trimEnd()},${secret}\n`
  const extra = readCsvExport({ sheets: wide, rowCounts: counts })
  expect(extra.ok).toBe(false)
  if (!extra.ok) {
    expect(extra.lines).toContainEqual(expect.objectContaining({
      sheet: 'Poslovni partneri',
      fault: 'invalid',
      rowId: 1,
    }))
    expect(JSON.stringify(extra.lines)).not.toContain(secret)
  }
})

it('stops on a counts file or a CSV that is not the shape, without its text', () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-csv-bad-'))
  try {
    writeFileSync(join(directory, EXPORT_ROW_COUNTS_FILE), `{"Klijenti":"${secret}"}`)
    const countsOnly = readCsvExportDirectory({ csvDirectory: directory, stagingDirectory: directory })
    expect(countsOnly.ok).toBe(false)
    if (!countsOnly.ok)
      expect(JSON.stringify(countsOnly.lines)).not.toContain(secret)

    const broken = readCsvExport({
      sheets: { ...files(), Klijenti: `"${secret}` },
      rowCounts: counts,
    })
    expect(broken.ok).toBe(false)
    if (!broken.ok)
      expect(JSON.stringify(broken.lines)).not.toContain(secret)
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

function files(): Record<'Klijenti' | 'Rezervacije 2026' | 'Poslovni partneri', string> {
  return {
    'Klijenti': csv(bookerColumns.map(column => column.header), [blank(bookerColumns.length)], ','),
    'Rezervacije 2026': bookingCsv(','),
    'Poslovni partneri': partnerCsv(','),
  }
}

function bookingCsv(delimiter: ',' | ';'): string {
  const headers = bookingColumns.map(column => column.header)
  const row = blank(headers.length)
  row[bookingColumns.findIndex(column => column.property === 'bookingDate')] = '15.6.2026'
  row[bookingColumns.findIndex(column => column.property === 'origin')] = 'North Field'
  row[bookingColumns.findIndex(column => column.property === 'destination')] = 'South Town'
  row[bookingColumns.findIndex(column => column.property === 'passengers')] = '2'
  row[bookingColumns.findIndex(column => column.property === 'priceEur')] = '1.234,50'
  row[bookingColumns.findIndex(column => column.property === 'stops')] = 'Stop A\nStop B'
  row[bookingColumns.findIndex(column => column.property === 'address')] = 'Harbour Street, 4'
  return csv(headers, [row], delimiter)
}

function partnerCsv(delimiter: ',' | ';'): string {
  const headers = businessPartnerColumns.map(column => column.header)
  const row = blank(headers.length)
  row[businessPartnerColumns.findIndex(column => column.property === 'name')] = 'North Agency'
  row[businessPartnerColumns.findIndex(column => column.property === 'partnerId')] = 'partner-1'
  return csv(headers, [row], delimiter)
}

function blank(width: number): string[] {
  const row: string[] = []
  for (let index = 0; index < width; index++)
    row.push('')
  return row
}

function csv(headers: readonly string[], rows: string[][], delimiter: ',' | ';'): string {
  const line = (cells: readonly string[]) => cells.map(cell => quote(cell, delimiter)).join(delimiter)
  return `${[line(headers), ...rows.map(line)].join('\n')}\n`
}

function quote(cell: string, delimiter: string): string {
  if (cell.includes(delimiter) || cell.includes('"') || cell.includes('\n') || cell.includes('\r'))
    return `"${cell.replaceAll('"', '""')}"`
  return cell
}
