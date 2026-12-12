import type { Buffer } from 'node:buffer'
import type { BookerRow, BookingRow, BusinessPartnerRow, LegacyExport } from '../export-model'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { csvPackSidecars, readCsvPack } from '../csv-export'
import { EXPORT_ROW_COUNTS_FILE } from '../export-row-counts'
import { bookerColumns, bookingColumns, businessPartnerColumns } from '../export-shape'
import { emptyPart2, fakeExportSource, fakePorts, fakeStagingStore, fakeTerminal, fakeTransport } from '../fakes'
import { inventedAirportsFile, writeAirportsFile } from '../invented-airports'
import { normaliseLegacyText } from '../normalise'
import { exportShapeStop } from '../report'
import { runLegacyImport } from '../run'
import { reportScreen } from '../terminal'

/**
 * Seam: one invent run through the ports. The rows are invented stand-ins.
 * Nothing here is a row of the real export. Expected tokens are read back
 * from the CSV adapter, not recomputed beside the generator.
 */

const tenantId = '11111111-1111-4111-8111-111111111111'
const server = 'https://import.example.test'
const directory = mkdtempSync(join(tmpdir(), 'legacy-import-621-'))
const archive = join(directory, 'real.gpg')
const rehearsal = join(directory, 'rehearsal.gpg')

const sourceSecrets = [
  'Ada Marin',
  'Bea Novak',
  'South Town',
  'Mill Road, 4',
  'ada@example.test',
  'phone-621',
  'tax-621',
  'partner-1',
  'booking-1',
  'booking-2',
  'Stop A',
  'Stop B',
  'North Co',
  'North Agency',
  'Partner Street 1',
  'note-621',
]

function inventArgs(): string[] {
  return [
    'invent',
    '--tenant',
    tenantId,
    '--server',
    server,
    '--archive',
    archive,
    '--rehearsal-archive',
    rehearsal,
    '--airports',
    inventedAirportsFile,
  ]
}

it('invents a place the airports file does not name', async () => {
  const file = writeAirportsFile({ iata: 'WST', spellings: ['West Strip'] })
  const args = inventArgs()
  args[args.indexOf('--airports') + 1] = file
  const staging = fakeStagingStore()
  const result = await runLegacyImport(args, fakePorts({
    transport: fakeTransport(() => {
      throw new Error('invent sent a request')
    }).transport,
    exportSource: fakeExportSource({ ok: true, export: sourceExport() }),
    staging: staging.store,
    terminal: fakeTerminal({}).terminal,
  }))
  expect(result).toEqual({ exitCode: 0, message: '', report: [] })
  const read = readBack(staging.snapshot().part2.exportBytes)
  expect(read.bookings[0]?.destination).not.toBe('North Field')
  expect(read.bookings[1]?.destination).not.toBe('north field')
  expect(read.bookings[0]?.destination).toBe(read.bookings[1]?.destination)
})

it('writes an invented export the CSV adapter can read, and does not sign in', async () => {
  const transport = fakeTransport(() => {
    throw new Error('invent sent a request')
  })
  const terminal = fakeTerminal({ email: 'operator@example.test', password: 'prompt-secret' })
  const staging = fakeStagingStore()
  const result = await runLegacyImport(inventArgs(), fakePorts({
    transport: transport.transport,
    exportSource: fakeExportSource({ ok: true, export: sourceExport() }),
    staging: staging.store,
    terminal: terminal.terminal,
  }))

  expect(result).toEqual({ exitCode: 0, message: '', report: [] })
  expect(transport.requests).toEqual([])
  expect(terminal.prompts).toEqual([])

  const bytes = staging.snapshot().part2.exportBytes
  expect(bytes).not.toBeNull()
  if (bytes === null)
    return
  const read = readCsvPack(bytes)
  expect(read).not.toBeNull()
  if (read === null || !read.ok)
    return

  const files = csvPackSidecars(bytes)
  expect(files).not.toBeNull()
  if (files === null)
    return
  expect(header(files.get('Klijenti.csv'))).toBe(bookerColumns.map(column => column.header).join(','))
  expect(header(files.get('Rezervacije 2026.csv'))).toBe(bookingColumns.map(column => column.header).join(','))
  expect(header(files.get('Poslovni partneri.csv'))).toBe(businessPartnerColumns.map(column => column.header).join(','))
  expect(JSON.parse(files.get(EXPORT_ROW_COUNTS_FILE)?.toString('utf8') ?? '')).toEqual({
    'Klijenti': 2,
    'Rezervacije 2026': 2,
    'Poslovni partneri': 1,
  })

  const guest = read.export.bookings[0]?.guest
  const other = read.export.bookers[0]?.otherNames?.split(' | ')[1]
  expect(guest).toBe(read.export.bookings[1]?.guest)
  expect(guest).toBe(read.export.bookers[0]?.name)
  expect(read.export.bookers[0]?.otherNames?.split(' | ')[0]).toBe(guest)
  expect(other).not.toBe(guest)
  expect(read.export.bookers[0]?.email).toBe(read.export.bookers[0]?.bookerKey)
  expect(read.export.bookings[0]?.bookerKey).toBe(read.export.bookers[0]?.email)
  expect(read.export.bookings[0]?.partnerId).toBe(read.export.bookings[1]?.partnerId)
  expect(read.export.bookings[0]?.partnerId).toBe(read.export.businessPartners[0]?.partnerId)
  expect(read.export.bookings[0]?.origin).toBe(read.export.bookings[1]?.origin)
  expect(read.export.bookings[1]?.accommodation).toBe(read.export.bookings[0]?.origin)
  expect(read.export.bookings[0]?.issuer).toBe(read.export.bookings[1]?.issuer)
  expect(read.export.bookings[0]?.destination).toBe('North Field')
  expect(read.export.bookings[1]?.destination).toBe('north field')
  expect(read.export.bookings[0]?.status).toBe('potvrdeno')
  expect(read.export.bookings[1]?.status).toBeNull()
  expect(read.export.bookings[0]?.systemStatus).toBe('confirmed')
  expect(read.export.bookings[0]?.bookingSource).toBe('kanal')
  expect(read.export.businessPartners[0]?.active).toBe('Da')
  expect(read.export.businessPartners[0]?.sourceType).toBe('B2B')
  expect(read.export.businessPartners[0]?.country).toBe('HR')
  expect(read.export.bookings[0]?.passengers).toBe(read.export.bookings[1]?.passengers)
  expect(read.export.bookings[0]?.passengers).not.toBe(3)
  expect(read.export.bookings[0]?.priceEur).not.toBe(12.5)
  expect(read.export.bookings[0]?.bookingDate).toBe(read.export.bookings[1]?.bookingDate)
  expect(read.export.bookings[0]?.bookingDate).not.toBe('2026-06-15')
  expect(read.export.bookings[0]?.bookingTime).toBe(read.export.bookings[1]?.bookingTime)
  expect(read.export.bookings[0]?.bookingTime).toMatch(/^\d{2}:\d{2}$/)
  expect(read.export.bookings[0]?.bookingTime).not.toBe('08:15')
  expect(read.export.bookings[0]?.stops).toBe(read.export.bookings[1]?.stops)
  expect(read.export.bookings[0]?.stops).toContain('\n')
  expect(read.export.bookers[1]?.name).toBeNull()
  expect(read.export.bookings[0]?.needsCheck).toBeNull()
  expect(read.export.bookings[0]?.guestEmail).toBeNull()
  expect(read.export.bookers).toHaveLength(2)
  expect(read.export.bookings).toHaveLength(2)
  expect(read.export.businessPartners).toHaveLength(1)

  const dumped = JSON.stringify(read.export)
  for (const secret of sourceSecrets)
    expect(dumped, secret).not.toContain(secret)
  expect(dumped).not.toContain('prompt-secret')
})

it('uses one invented value for spellings the location rules treat as one place', async () => {
  const staging = fakeStagingStore()
  const result = await runLegacyImport(inventArgs(), fakePorts({
    exportSource: fakeExportSource({
      ok: true,
      export: {
        bookers: [],
        bookings: [
          booking({ guest: 'South Hotel', origin: 'South Hotel', bookingId: 'hotel-1' }),
          booking({ guest: 'south hotel', origin: 'south hotel', bookingId: 'hotel-2' }),
        ],
        businessPartners: [],
      },
    }),
    staging: staging.store,
  }))

  expect(result.exitCode).toBe(0)
  const read = readBack(staging.snapshot().part2.exportBytes)
  const guest = read.bookings[0]?.guest
  expect(guest).toBe(read.bookings[1]?.guest)
  expect(guest).toBe(read.bookings[0]?.origin)
  expect(guest).toBe(read.bookings[1]?.origin)
  expect(guest).not.toBe('South Hotel')
  expect(guest).not.toBe('south hotel')
})

it('does not write a token that normalises onto a source value', async () => {
  const staging = fakeStagingStore()
  const result = await runLegacyImport(inventArgs(), fakePorts({
    exportSource: fakeExportSource({
      ok: true,
      export: {
        bookers: [],
        bookings: [booking({ guest: 'Inv 1', bookingId: 'inv-source' })],
        businessPartners: [],
      },
    }),
    staging: staging.store,
  }))

  expect(result.exitCode).toBe(0)
  const read = readBack(staging.snapshot().part2.exportBytes)
  const guest = read.bookings[0]?.guest
  expect(typeof guest).toBe('string')
  expect(normaliseLegacyText(guest ?? '')).not.toBe(normaliseLegacyText('Inv 1'))
  expect(JSON.stringify(read)).not.toContain('Inv 1')
})

it('stops when an identifying value would be copied and writes nothing', async () => {
  const bookings: BookingRow[] = []
  for (let index = 1; index <= 32; index++)
    bookings.push(booking({ guest: `inv-${index}`, bookingId: `id-${index}` }))
  bookings.push(booking({ guest: 'Ada Marin', bookingId: 'id-ada' }))
  const staging = fakeStagingStore({ part2: { ...emptyPart2(), exportBytes: Uint8Array.from([7]) } })
  const terminal = fakeTerminal({})
  const result = await runLegacyImport(inventArgs(), fakePorts({
    exportSource: fakeExportSource({
      ok: true,
      export: { bookers: [], bookings, businessPartners: [] },
    }),
    staging: staging.store,
    terminal: terminal.terminal,
  }))

  expect(result.exitCode).toBe(1)
  expect(result.report).toEqual([{
    class: 'stop',
    reason: 'invented-value-matched',
    record: 'archive',
  }])
  expect(reportScreen(result.report)).toBe('An invented value matched the source.\n')
  expect(JSON.stringify(result.report)).not.toContain('Ada')
  expect(JSON.stringify(result.report)).not.toContain('inv-1')
  expect(staging.snapshot().part2.exportBytes).toEqual(Uint8Array.from([7]))
  expect(terminal.prompts).toEqual([])
})

it('returns a shape stop from the export and does not write', async () => {
  const line = exportShapeStop({ fault: 'missing' })
  const staging = fakeStagingStore()
  const result = await runLegacyImport(inventArgs(), fakePorts({
    exportSource: fakeExportSource({ ok: false, lines: [line] }),
    staging: staging.store,
  }))
  expect(result).toEqual({ exitCode: 1, message: '', report: [line] })
  expect(staging.snapshot().part2.exportBytes).toBeNull()
})

it('invents an empty export with the same sheets and counts', async () => {
  const staging = fakeStagingStore()
  const result = await runLegacyImport(inventArgs(), fakePorts({
    exportSource: fakeExportSource({
      ok: true,
      export: { bookers: [], bookings: [], businessPartners: [] },
    }),
    staging: staging.store,
  }))
  expect(result.exitCode).toBe(0)
  const bytes = staging.snapshot().part2.exportBytes
  expect(bytes).not.toBeNull()
  if (bytes === null)
    return
  const read = readCsvPack(bytes)
  expect(read).toEqual({ ok: true, export: { bookers: [], bookings: [], businessPartners: [] } })
  const files = csvPackSidecars(bytes)
  expect(JSON.parse(files?.get(EXPORT_ROW_COUNTS_FILE)?.toString('utf8') ?? '')).toEqual({
    'Klijenti': 0,
    'Rezervacije 2026': 0,
    'Poslovni partneri': 0,
  })
})

function readBack(bytes: Uint8Array | null) {
  expect(bytes).not.toBeNull()
  if (bytes === null)
    throw new Error('invent wrote nothing')
  const read = readCsvPack(bytes)
  expect(read?.ok).toBe(true)
  if (read === null || !read.ok)
    throw new Error('invent wrote a pack the CSV adapter cannot read')
  return read.export
}

function header(bytes: Buffer | undefined): string {
  return bytes?.toString('utf8').split('\n')[0] ?? ''
}

function sourceExport(): LegacyExport {
  return {
    bookers: [
      booker({
        name: 'Ada Marin',
        email: 'ada@example.test',
        phone: 'phone-621',
        bookingsInExport: 2,
        otherNames: 'Ada Marin | Bea Novak',
        bookerKey: 'ada@example.test',
      }),
      booker({}),
    ],
    bookings: [
      booking({
        guest: 'Ada Marin',
        origin: 'South Town',
        destination: 'North Field',
        status: 'potvrdeno',
        systemStatus: 'confirmed',
        bookingSource: 'kanal',
        passengers: 3,
        priceEur: 12.5,
        bookingTime: '08:15',
        stops: 'Stop A\nStop B',
        partnerId: 'partner-1',
        bookerKey: 'ada@example.test',
        bookingId: 'booking-1',
        issuer: 'North Co',
        note: 'note-621',
      }),
      booking({
        guest: 'Ada Marin',
        origin: 'South Town',
        destination: 'north field',
        accommodation: 'South Town',
        address: 'Mill Road, 4',
        passengers: 3,
        priceEur: 12.5,
        bookingTime: '08:15',
        stops: 'Stop A\nStop B',
        partnerId: 'partner-1',
        bookerKey: 'ada@example.test',
        bookingId: 'booking-2',
        issuer: 'North Co',
      }),
    ],
    businessPartners: [
      partner({
        name: 'North Agency',
        partnerId: 'partner-1',
        active: 'Da',
        sourceType: 'B2B',
        country: 'HR',
        taxId: 'tax-621',
        phone: 'phone-621',
        address: 'Partner Street 1',
        paymentTermDays: 14,
        bookingsInExport: 2,
      }),
    ],
  }
}

function booker(values: Partial<BookerRow> = {}): BookerRow {
  return { ...blank(bookerColumns), ...values }
}

function booking(values: Partial<BookingRow> = {}): BookingRow {
  return {
    ...blank(bookingColumns),
    bookingDate: '2026-06-15',
    origin: 'South Town',
    destination: 'North Field',
    ...values,
  }
}

function partner(values: Partial<BusinessPartnerRow> = {}): BusinessPartnerRow {
  return {
    ...blank(businessPartnerColumns),
    name: 'North Agency',
    partnerId: 'partner-1',
    ...values,
  }
}

function blank<Row extends Record<string, string | number | null>>(
  columns: readonly { readonly property: string }[],
): Row {
  const row = {} as Row
  for (const column of columns)
    row[column.property as keyof Row] = null as Row[keyof Row]
  return row
}
