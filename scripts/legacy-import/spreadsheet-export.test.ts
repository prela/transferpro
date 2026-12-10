import { expect, it } from 'vitest'
import { bookerColumns, bookingColumns, businessPartnerColumns } from './export-shape'
import { readSpreadsheetExport } from './spreadsheet-export'

const secret = 'SECRET-CELL'

it('reads an invented workbook into typed rows', async () => {
  const parsed = await readSpreadsheetExport(workbook([
    { name: 'Klijenti', headers: bookerColumns.map(column => column.header), rows: [bookerRow()] },
    {
      name: 'Rezervacije 2026',
      headers: bookingColumns.map(column => column.header),
      rows: [bookingRow()],
    },
    {
      name: 'Poslovni partneri',
      headers: businessPartnerColumns.map(column => column.header),
      rows: [partnerRow()],
    },
  ]))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok)
    return
  expect(parsed.export.bookings[0]).toMatchObject({
    bookingDate: '2026-06-15',
    origin: 'North Field',
    destination: 'South Town',
    passengers: 2,
    stops: 'Stop A\nStop B',
    guest: null,
  })
  expect(parsed.export.businessPartners[0]).toMatchObject({ name: 'North Agency', partnerId: 'partner-1' })
  expect(parsed.export.bookers[0]).toMatchObject({ name: 'North Guest', email: null })
})

it('reads a time-only hh:mm cell in Vrijeme as HH:MM', async () => {
  const row = bookingRow()
  row[bookingColumns.findIndex(column => column.property === 'bookingTime')] = { time: '09:15' }
  const parsed = await readSpreadsheetExport(bookingWorkbook(row))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok)
    return
  expect(parsed.export.bookings[0]?.bookingTime).toBe('09:15')
  expect(parsed.export.bookings[0]?.bookingDate).toBe('2026-06-15')
})

it('reads a time-only 00:00 cell in Vrijeme as 00:00', async () => {
  const row = bookingRow()
  row[bookingColumns.findIndex(column => column.property === 'bookingTime')] = { time: '00:00' }
  const parsed = await readSpreadsheetExport(bookingWorkbook(row))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok)
    return
  expect(parsed.export.bookings[0]?.bookingTime).toBe('00:00')
  expect(parsed.export.bookings[0]?.bookingDate).toBe('2026-06-15')
})

it('keeps a serial of zero in Datum vožnje as the library calendar day', async () => {
  const row = bookingRow()
  // The fixture's epoch serial is 0. The reader returns 31 December 1899, midnight.
  row[bookingColumns.findIndex(column => column.property === 'bookingDate')] = { date: '1899-12-30' }
  const parsed = await readSpreadsheetExport(bookingWorkbook(row))
  expect(parsed.ok).toBe(true)
  if (!parsed.ok)
    return
  expect(parsed.export.bookings[0]?.bookingDate).toBe('1899-12-31')
})

it('stops on a calendar date in Vrijeme and does not repeat the value', async () => {
  const row = bookingRow()
  row[bookingColumns.findIndex(column => column.property === 'bookingTime')] = { date: '2026-04-02' }
  const parsed = await readSpreadsheetExport(bookingWorkbook(row))
  expect(parsed.ok).toBe(false)
  if (parsed.ok)
    return
  expect(parsed.lines).toContainEqual(expect.objectContaining({
    sheet: 'Rezervacije 2026',
    field: 'Vrijeme',
    fault: 'invalid',
    rowId: 1,
  }))
  expect(JSON.stringify(parsed.lines)).not.toContain('2026-04-02')
})

it('stops on a time-only cell with seconds and does not repeat the clock', async () => {
  const row = bookingRow()
  row[bookingColumns.findIndex(column => column.property === 'bookingTime')] = { time: '09:15:30' }
  const parsed = await readSpreadsheetExport(bookingWorkbook(row))
  expect(parsed.ok).toBe(false)
  if (parsed.ok)
    return
  expect(parsed.lines).toContainEqual(expect.objectContaining({
    sheet: 'Rezervacije 2026',
    field: 'Vrijeme',
    fault: 'invalid',
    rowId: 1,
  }))
  const text = JSON.stringify(parsed.lines)
  expect(text).not.toContain('09:15:30')
  expect(text).not.toContain('09:15')
})

it('stops when a header, a timed date, or the bytes are not the shape, and does not repeat them', async () => {
  const headers: string[] = bookingColumns.map(column => column.header)
  headers[0] = secret
  const shifted = await readSpreadsheetExport(workbook([
    { name: 'Klijenti', headers: bookerColumns.map(column => column.header), rows: [bookerRow()] },
    { name: 'Rezervacije 2026', headers, rows: [bookingRow()] },
    { name: 'Poslovni partneri', headers: businessPartnerColumns.map(column => column.header), rows: [partnerRow()] },
  ]))
  expect(shifted.ok).toBe(false)
  if (!shifted.ok) {
    expect(shifted.lines).toContainEqual(expect.objectContaining({
      sheet: 'Rezervacije 2026',
      field: 'Datum vožnje',
      fault: 'invalid',
    }))
    expect(JSON.stringify(shifted.lines)).not.toContain(secret)
  }

  const row = bookingRow()
  row[bookingColumns.findIndex(column => column.property === 'bookingDate')] = { date: '2026-06-15', fraction: 0.5 }
  const timed = await readSpreadsheetExport(workbook([
    { name: 'Klijenti', headers: bookerColumns.map(column => column.header), rows: [bookerRow()] },
    { name: 'Rezervacije 2026', headers: bookingColumns.map(column => column.header), rows: [row] },
    { name: 'Poslovni partneri', headers: businessPartnerColumns.map(column => column.header), rows: [partnerRow()] },
  ]))
  expect(timed.ok).toBe(false)
  if (!timed.ok) {
    expect(timed.lines).toContainEqual(expect.objectContaining({ field: 'Datum vožnje', fault: 'invalid' }))
    expect(JSON.stringify(timed.lines)).not.toContain('12:00')
  }

  const bytes = new TextEncoder().encode(secret)
  const broken = await readSpreadsheetExport(bytes)
  expect(broken.ok).toBe(false)
  if (!broken.ok)
    expect(JSON.stringify(broken.lines)).not.toContain(secret)
})

type Cell = string | number | { readonly date: string, readonly fraction?: number } | { readonly time: string } | null

function bookerRow(): Cell[] {
  const row: Cell[] = bookerColumns.map(() => null)
  row[bookerColumns.findIndex(column => column.property === 'name')] = 'North Guest'
  return row
}

function bookingRow(): Cell[] {
  const row: Cell[] = bookingColumns.map(() => null)
  row[bookingColumns.findIndex(column => column.property === 'bookingDate')] = { date: '2026-06-15' }
  row[bookingColumns.findIndex(column => column.property === 'origin')] = 'North Field'
  row[bookingColumns.findIndex(column => column.property === 'destination')] = 'South Town'
  row[bookingColumns.findIndex(column => column.property === 'passengers')] = 2
  row[bookingColumns.findIndex(column => column.property === 'stops')] = 'Stop A\nStop B'
  return row
}

function partnerRow(): Cell[] {
  const row: Cell[] = businessPartnerColumns.map(() => null)
  row[businessPartnerColumns.findIndex(column => column.property === 'name')] = 'North Agency'
  row[businessPartnerColumns.findIndex(column => column.property === 'partnerId')] = 'partner-1'
  return row
}

/**
 * A small xlsx written as the Office XML, so the fixture is invented here
 * and does not depend on a second spreadsheet library.
 */
function workbook(sheets: ReadonlyArray<{ name: string, headers: readonly string[], rows: ReadonlyArray<readonly Cell[]> }>): Uint8Array {
  const shared: string[] = []
  function stringIndex(value: string): number {
    const found = shared.indexOf(value)
    if (found >= 0)
      return found
    shared.push(value)
    return shared.length - 1
  }

  const sheetXml = sheets.map((sheet) => {
    const width = sheet.headers.length
    const table = [sheet.headers.map(header => header as Cell), ...sheet.rows.map(row => pad(row, width))]
    const rows = table.map((row, rowIndex) => {
      const cells = row.flatMap((cell, columnIndex) => {
        if (cell === null || cell === '')
          return []
        const ref = `${columnName(columnIndex)}${rowIndex + 1}`
        if (typeof cell === 'number')
          return [`<c r="${ref}"><v>${cell}</v></c>`]
        if (typeof cell === 'object') {
          if ('time' in cell)
            return [`<c r="${ref}" s="2"><v>${timeSerial(cell.time)}</v></c>`]
          const serial = excelSerial(cell.date) + (cell.fraction ?? 0)
          return [`<c r="${ref}" s="1"><v>${serial}</v></c>`]
        }
        return [`<c r="${ref}" t="s"><v>${stringIndex(cell)}</v></c>`]
      })
      return `<row r="${rowIndex + 1}">${cells.join('')}</row>`
    })
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join('')}</sheetData></worksheet>`
  })

  const files = new Map<string, string>()
  files.set('[Content_Types].xml', contentTypes(sheets.length))
  files.set('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`)
  files.set('xl/_rels/workbook.xml.rels', workbookRels(sheets.length))
  files.set('xl/workbook.xml', workbookXml(sheets.map(sheet => sheet.name)))
  files.set('xl/styles.xml', stylesXml())
  files.set('xl/sharedStrings.xml', sharedStringsXml(shared))
  sheetXml.forEach((xml, index) => files.set(`xl/worksheets/sheet${index + 1}.xml`, xml))
  return zip(files)
}

function pad(row: readonly Cell[], width: number): Cell[] {
  return Array.from({ length: width }, (_, index) => row[index] ?? null)
}

function columnName(index: number): string {
  let n = index + 1
  let name = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    name = String.fromCharCode(65 + rem) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

function bookingWorkbook(booking: Cell[]): Uint8Array {
  return workbook([
    { name: 'Klijenti', headers: bookerColumns.map(column => column.header), rows: [bookerRow()] },
    { name: 'Rezervacije 2026', headers: bookingColumns.map(column => column.header), rows: [booking] },
    { name: 'Poslovni partneri', headers: businessPartnerColumns.map(column => column.header), rows: [partnerRow()] },
  ])
}

function excelSerial(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number)
  return Math.round((Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1) - Date.UTC(1899, 11, 30)) / 86_400_000)
}

/** A time-only serial is a fraction of a day, below 1. The clock is invented. */
function timeSerial(clock: string): number {
  const [hours, minutes, seconds] = clock.split(':').map(Number)
  return ((hours ?? 0) * 3600 + (minutes ?? 0) * 60 + (seconds ?? 0)) / 86_400
}

function xml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\n', '&#10;')
}

function contentTypes(count: number): string {
  const sheets = Array.from({ length: count }, (_, index) =>
    `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${sheets}
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`
}

function workbookRels(count: number): string {
  const sheets = Array.from({ length: count }, (_, index) =>
    `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets}
  <Relationship Id="rId${count + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
  <Relationship Id="rId${count + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
}

function workbookXml(names: readonly string[]): string {
  const sheets = names.map((name, index) =>
    `<sheet name="${xml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheets}</sheets>
</workbook>`
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="hh:mm"/></numFmts>
  <fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`
}

function sharedStringsXml(values: readonly string[]): string {
  const items = values.map(value => `<si><t>${xml(value)}</t></si>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${values.length}" uniqueCount="${values.length}">${items}</sst>`
}

function zip(files: ReadonlyMap<string, string>): Uint8Array {
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  const encoder = new TextEncoder()
  for (const [name, content] of files) {
    const nameBytes = encoder.encode(name)
    const data = encoder.encode(content)
    const crc = crc32(data)
    const local = new Uint8Array(30 + nameBytes.length + data.length)
    const view = new DataView(local.buffer)
    view.setUint32(0, 0x04034B50, true)
    view.setUint16(8, 0, true)
    view.setUint32(14, crc, true)
    view.setUint32(18, data.length, true)
    view.setUint32(22, data.length, true)
    view.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(data, 30 + nameBytes.length)
    chunks.push(local)
    const header = new Uint8Array(46 + nameBytes.length)
    const headerView = new DataView(header.buffer)
    headerView.setUint32(0, 0x02014B50, true)
    headerView.setUint32(16, crc, true)
    headerView.setUint32(20, data.length, true)
    headerView.setUint32(24, data.length, true)
    headerView.setUint16(28, nameBytes.length, true)
    headerView.setUint32(42, offset, true)
    header.set(nameBytes, 46)
    central.push(header)
    offset += local.length
  }
  const centralSize = central.reduce((sum, header) => sum + header.length, 0)
  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054B50, true)
  endView.setUint16(8, files.size, true)
  endView.setUint16(10, files.size, true)
  endView.setUint32(12, centralSize, true)
  endView.setUint32(16, offset, true)
  const total = offset + centralSize + end.length
  const out = new Uint8Array(total)
  let cursor = 0
  for (const chunk of [...chunks, ...central, end]) {
    out.set(chunk, cursor)
    cursor += chunk.length
  }
  return out
}

function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0)
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}
