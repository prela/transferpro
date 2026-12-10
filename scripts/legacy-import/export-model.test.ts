import type { RawCell, RawSheet } from './export-model'
import type { ExportColumn } from './export-shape'
import { expect, it } from 'vitest'
import { parseLegacyExport } from './export-model'
import { bookerColumns, bookingColumns, businessPartnerColumns, exportHeadersMatchColumns } from './export-shape'

const secret = 'SECRET-CELL'
const empty: RawCell = { kind: 'empty' }

it('names every column of the reviewed shape, and only those', () => {
  expect(exportHeadersMatchColumns).toBe(true)
  expect(bookerColumns).toHaveLength(7)
  expect(bookingColumns).toHaveLength(46)
  expect(businessPartnerColumns).toHaveLength(14)
  expect(bookingColumns.filter(column => column.required).map(column => column.header)).toEqual([
    'Datum vožnje',
    'Polazište',
    'Odredište',
  ])
  expect(businessPartnerColumns.filter(column => column.required).map(column => column.header)).toEqual([
    'Naziv partnera',
    'ID partnera',
  ])
  expect(bookerColumns.filter(column => column.required)).toEqual([])
  for (const column of [...bookerColumns, ...bookingColumns, ...businessPartnerColumns]) {
    if (column.required)
      expect(column.always, column.header).toBe(true)
  }
})

it('types an invented row of each sheet, including a line break and an empty cell', () => {
  const parsed = parseLegacyExport([
    sheet(bookerColumns, 'Klijenti', [{ name: text('North Guest'), email: empty }]),
    sheet(bookingColumns, 'Rezervacije 2026', [{
      bookingDate: date('2026-06-15'),
      origin: text('North Field'),
      destination: text('South Town'),
      guest: empty,
      stops: multiline('Stop A\nStop B'),
      passengers: number(2),
      priceEur: number(12.5),
      needsCheck: empty,
    }]),
    sheet(businessPartnerColumns, 'Poslovni partneri', [{
      name: text('North Agency'),
      partnerId: text('partner-1'),
      active: empty,
      paymentTermDays: number(14),
    }]),
  ])
  expect(parsed.ok).toBe(true)
  if (!parsed.ok)
    return
  expect(parsed.export.bookers[0]).toMatchObject({ name: 'North Guest', email: null, bookerKey: null })
  expect(parsed.export.bookings[0]).toMatchObject({
    bookingDate: '2026-06-15',
    origin: 'North Field',
    destination: 'South Town',
    guest: null,
    stops: 'Stop A\nStop B',
    passengers: 2,
    priceEur: 12.5,
    needsCheck: null,
    accommodation: null,
  })
  expect(parsed.export.businessPartners[0]).toMatchObject({
    name: 'North Agency',
    partnerId: 'partner-1',
    active: null,
    paymentTermDays: 14,
  })
  expect(Object.keys(parsed.export.bookings[0] ?? {}).sort()).toEqual(bookingColumns.map(column => column.property).sort())
})

it('accepts an empty cell in an always column the import does not read', () => {
  const parsed = parseLegacyExport(validSheets())
  expect(parsed.ok).toBe(true)
  if (!parsed.ok)
    return
  expect(parsed.export.bookings[0]?.guest).toBeNull()
  expect(parsed.export.bookings[0]?.issuer).toBeNull()
  expect(parsed.export.businessPartners[0]?.active).toBeNull()
  expect(parsed.export.bookers[0]?.name).toBeNull()
})

it('stops on an empty cell in a column the import reads, and does not repeat the row', () => {
  const bookings = sheet(bookingColumns, 'Rezervacije 2026', [{
    bookingDate: date('2026-06-15'),
    origin: empty,
    destination: text('South Town'),
    guest: text(secret),
  }])
  const parsed = parseLegacyExport([
    sheet(bookerColumns, 'Klijenti', [{}]),
    bookings,
    sheet(businessPartnerColumns, 'Poslovni partneri', [{ name: text('North Agency'), partnerId: text('partner-1') }]),
  ])
  expect(parsed.ok).toBe(false)
  if (parsed.ok)
    return
  expect(parsed.lines).toContainEqual({
    class: 'stop',
    reason: 'export-shape',
    record: 'review-list',
    sheet: 'Rezervacije 2026',
    field: 'Polazište',
    fault: 'missing',
    rowId: 1,
  })
  expect(JSON.stringify(parsed.lines)).not.toContain(secret)
})

it('stops when a cell has the wrong kind, including a line break in a text column', () => {
  const wrongNumber = parseLegacyExport([
    ...validSheets().slice(0, 1),
    sheet(bookingColumns, 'Rezervacije 2026', [{
      bookingDate: date('2026-06-15'),
      origin: text('North Field'),
      destination: text('South Town'),
      passengers: text(secret),
    }]),
    validSheets()[2]!,
  ])
  expect(wrongNumber.ok).toBe(false)
  if (!wrongNumber.ok) {
    expect(wrongNumber.lines).toContainEqual(expect.objectContaining({
      sheet: 'Rezervacije 2026',
      field: 'Putnici',
      fault: 'invalid',
      rowId: 1,
    }))
    expect(JSON.stringify(wrongNumber.lines)).not.toContain(secret)
  }

  const brokenText = parseLegacyExport([
    validSheets()[0]!,
    sheet(bookingColumns, 'Rezervacije 2026', [{
      bookingDate: date('2026-06-15'),
      origin: text('North Field'),
      destination: text('South Town'),
      guest: multiline(`line\n${secret}`),
    }]),
    validSheets()[2]!,
  ])
  expect(brokenText.ok).toBe(false)
  if (!brokenText.ok) {
    expect(brokenText.lines).toContainEqual(expect.objectContaining({ field: 'Gost', fault: 'invalid' }))
    expect(JSON.stringify(brokenText.lines)).not.toContain(secret)
  }
})

it('stops when the never-filled column has a value, or a date is not midnight', () => {
  const flagged = parseLegacyExport([
    validSheets()[0]!,
    sheet(bookingColumns, 'Rezervacije 2026', [{
      bookingDate: date('2026-06-15'),
      origin: text('North Field'),
      destination: text('South Town'),
      needsCheck: text(secret),
    }]),
    validSheets()[2]!,
  ])
  expect(flagged.ok).toBe(false)
  if (!flagged.ok) {
    expect(flagged.lines).toContainEqual(expect.objectContaining({ field: 'Potrebna provjera', fault: 'invalid' }))
    expect(JSON.stringify(flagged.lines)).not.toContain(secret)
  }

  const timed = parseLegacyExport([
    validSheets()[0]!,
    sheet(bookingColumns, 'Rezervacije 2026', [{
      bookingDate: { kind: 'date', isoDate: secret },
      origin: text('North Field'),
      destination: text('South Town'),
    }]),
    validSheets()[2]!,
  ])
  expect(timed.ok).toBe(false)
  if (!timed.ok) {
    expect(timed.lines).toContainEqual(expect.objectContaining({ field: 'Datum vožnje', fault: 'invalid' }))
    expect(JSON.stringify(timed.lines)).not.toContain(secret)
  }
})

it('stops when the headers do not match, without repeating an unexpected header', () => {
  const valid = validSheets()
  const booking = valid[1]!
  const shifted: RawSheet = {
    name: booking.name,
    headers: [...booking.headers, secret],
    rows: booking.rows,
  }
  const parsed = parseLegacyExport([valid[0]!, shifted, valid[2]!])
  expect(parsed.ok).toBe(false)
  if (parsed.ok)
    return
  expect(parsed.lines).toContainEqual({
    class: 'stop',
    reason: 'export-shape',
    record: 'review-list',
    sheet: 'Rezervacije 2026',
    fault: 'invalid',
  })
  expect(JSON.stringify(parsed.lines)).not.toContain(secret)
})

it('stops when a sheet is missing or an unknown sheet is present, without its name', () => {
  const valid = validSheets()
  const missing = parseLegacyExport([valid[0]!, valid[1]!])
  expect(missing.ok).toBe(false)
  if (!missing.ok) {
    expect(missing.lines).toContainEqual({
      class: 'stop',
      reason: 'export-shape',
      record: 'review-list',
      sheet: 'Poslovni partneri',
      fault: 'missing',
    })
  }

  const extra = parseLegacyExport([...valid, { name: secret, headers: ['Klijent'], rows: [] }])
  expect(extra.ok).toBe(false)
  if (!extra.ok)
    expect(JSON.stringify(extra.lines)).not.toContain(secret)
})

function validSheets(): RawSheet[] {
  return [
    sheet(bookerColumns, 'Klijenti', [{}]),
    sheet(bookingColumns, 'Rezervacije 2026', [{
      bookingDate: date('2026-06-15'),
      origin: text('North Field'),
      destination: text('South Town'),
    }]),
    sheet(businessPartnerColumns, 'Poslovni partneri', [{
      name: text('North Agency'),
      partnerId: text('partner-1'),
    }]),
  ]
}

function sheet(columns: readonly ExportColumn[], name: string, rows: ReadonlyArray<Record<string, RawCell>>): RawSheet {
  return {
    name,
    headers: columns.map(column => column.header),
    rows: rows.map(row => columns.map(column => row[column.property] ?? { kind: 'empty' })),
  }
}

function text(value: string): RawCell {
  return { kind: 'text', text: value }
}

function multiline(value: string): RawCell {
  return { kind: 'multiline', text: value }
}

function number(value: number): RawCell {
  return { kind: 'number', value }
}

function date(isoDate: string): RawCell {
  return { kind: 'date', isoDate }
}
