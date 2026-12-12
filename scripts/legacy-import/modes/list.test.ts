import type { BookingRow } from '../export-model'
import type { Part2 } from '../ports'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { LOCATION_ADDRESS_MAX_LENGTH, LOCATION_NAME_MAX_LENGTH } from '../../../shared/index'
import { emptyPart2, fakeExportSource, fakePorts, fakeStagingStore, fakeTerminal, fakeTransport } from '../fakes'
import { inventedAirport, inventedAirportsFile, writeAirportsFile } from '../invented-airports'
import { LOCATION_RULES_VERSION } from '../location-rules'
import { exportShapeStop } from '../report'
import { readLocationReviewRows, writeLocationReviewRows } from '../review-list'
import { runLegacyImport } from '../run'

/**
 * Seam: one list-mode run through the ports. Expected names are the
 * spellings in the fixture, not a second copy of the normaliser.
 */

const exportBytes = Uint8Array.from([9, 8, 7])

function booking(input: {
  readonly date: string
  readonly origin: string
  readonly destination: string
  readonly accommodation?: string | null
  readonly address?: string | null
  readonly id?: string
}): BookingRow {
  return {
    bookingDate: input.date,
    bookingTime: null,
    bookingNumber: null,
    guest: null,
    nameOnBooking: null,
    origin: input.origin,
    destination: input.destination,
    passengers: null,
    status: null,
    priceEur: null,
    agency: null,
    issuer: null,
    guestEmail: null,
    guestPhone: null,
    flightNumber: null,
    address: input.address ?? null,
    accommodation: input.accommodation ?? null,
    pickupPlace: null,
    dropoffPlace: null,
    stops: null,
    accommodationContact: null,
    accommodationPhone: null,
    bookingContacts: null,
    driver: null,
    vehicle: null,
    requestedVehicle: null,
    durationMinutes: null,
    luggage: null,
    extraServices: null,
    billingName: null,
    billingAddress: null,
    billingTaxId: null,
    whoPays: null,
    collectedEur: null,
    advanceEur: null,
    subcontractorCostEur: null,
    agencyReference: null,
    note: null,
    sourceNote: null,
    needsCheck: null,
    bookingSource: null,
    sourceNumber: null,
    partnerId: null,
    bookerKey: null,
    bookingId: input.id ?? 'booking-1',
    systemStatus: null,
  }
}

async function listed(
  bookings: readonly BookingRow[],
  part2: Partial<Part2> = {},
  airports: { readonly iata: string, readonly spellings: readonly string[] } = inventedAirport,
) {
  const transport = fakeTransport(() => ({ status: 500, headers: {}, body: null }))
  const terminal = fakeTerminal({ password: 'prompt-secret' })
  const staging = fakeStagingStore({
    part2: { ...emptyPart2(), exportBytes, ...part2 },
  })
  const airportsFile = airports === inventedAirport ? inventedAirportsFile : writeAirportsFile(airports)
  const result = await runLegacyImport(['list', '--airports', airportsFile], fakePorts({
    transport: transport.transport,
    exportSource: fakeExportSource({ ok: true, export: { bookers: [], bookings, businessPartners: [] } }),
    staging: staging.store,
    terminal: terminal.terminal,
  }))
  return { result, transport, terminal, staging }
}

function listFile(part2: Part2): Uint8Array {
  const file = part2.reviewLists.find(item => item.name === 'locations.csv')
  if (file === undefined)
    throw new Error('missing review list')
  return file.bytes
}

function withCells(bytes: Uint8Array, edit: (rowId: number, section: string, name: string) => {
  readonly verdict?: string
  readonly survivingName?: string
  readonly survivingAddress?: string
  readonly placeName?: string
  readonly name?: string
  readonly fingerprint?: string
} | null, fingerprint = ''): Uint8Array {
  const table = readLocationReviewRows(bytes)
  if (table === null)
    throw new Error('review list')
  const nextFingerprint = fingerprint === '' ? table.fingerprint : fingerprint
  const rows = table.rows.map((row) => {
    const change = edit(Number(row.rowId), row.section, row.name)
    if (change === null)
      return { ...row, fingerprint: nextFingerprint }
    return {
      ...row,
      ...change,
      fingerprint: change.fingerprint ?? nextFingerprint,
    }
  })
  return writeLocationReviewRows(nextFingerprint, rows)
}

it('sends no request and asks for no secret', async () => {
  const run = await listed([
    booking({ date: '2026-01-01', origin: 'North Field', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane', id: 'source-key-9' }),
  ])
  expect(run.transport.requests).toEqual([])
  expect(run.terminal.prompts).toEqual([])
  expect(run.result.exitCode).toBe(0)
  expect(run.result.report).toEqual([])
  const plan = run.staging.snapshot().part2.locationPlan
  expect(plan.airportIata).toBe('NTH')
  expect(plan.locations).toEqual([
    { name: 'Cedar House', kind: 'hotel', address: '1 Lane', priceZone: 'South Town' },
  ])
  const file = listFile(run.staging.snapshot().part2)
  const csv = new TextDecoder().decode(file)
  expect([...file.subarray(0, 3)]).toEqual([0xEF, 0xBB, 0xBF])
  expect(csv).not.toContain('source-key-9')
  expect(csv).not.toContain('South Town')
  expect(csv).not.toContain('prompt-secret')
  expect(JSON.stringify(run.result.report)).not.toContain('Cedar House')
})

it('keeps hotel when any booking in the pair has an accommodation, and keeps every booking zone', async () => {
  const run = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'Zone North', accommodation: '1 Lane', address: '1 Lane' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'Zone South', address: '1 Lane' }),
    booking({ date: '2026-03-01', origin: 'North Town', destination: 'Zone South', address: '1 lane' }),
  ])
  expect(run.staging.snapshot().part2.locationPlan.locations).toEqual([
    { name: '1 lane', kind: 'hotel', address: '1 lane', priceZone: 'Zone South' },
  ])
})

it('merges on the normalised name and address and keeps the most frequent spelling', async () => {
  const run = await listed([
    booking({ date: '2026-06-01', origin: 'North Town', destination: 'South Town', accommodation: 'cedar   house', address: '1 lane' }),
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Čeđar-House!!', address: '1 Lane' }),
    booking({ date: '2026-01-02', origin: 'North Town', destination: 'South Town', accommodation: 'Čeđar-House!!', address: '1 Lane' }),
  ])
  expect(run.staging.snapshot().part2.locationPlan.locations).toEqual([
    { name: 'Čeđar-House!!', kind: 'hotel', address: '1 Lane', priceZone: 'South Town' },
  ])
  expect(run.staging.snapshot().part2.locationPlan.airportIata).toBeNull()
})

it('breaks a spelling tie with the most recent booking, then by the spelling itself', async () => {
  const older = booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' })
  const newer = booking({ date: '2026-06-01', origin: 'North Town', destination: 'South Town', accommodation: 'CEDAR HOUSE', address: '1 LANE' })
  const recent = await listed([older, newer])
  const reversed = await listed([newer, older])
  expect(recent.staging.snapshot().part2.locationPlan.locations).toEqual([
    { name: 'CEDAR HOUSE', kind: 'hotel', address: '1 LANE', priceZone: 'South Town' },
  ])
  expect(reversed.staging.snapshot().part2.locationPlan.locations).toEqual(recent.staging.snapshot().part2.locationPlan.locations)

  const sameDay = booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'CEDAR HOUSE', address: '1 LANE' })
  const tied = await listed([sameDay, older])
  const tiedReversed = await listed([older, sameDay])
  expect(tied.staging.snapshot().part2.locationPlan.locations[0]?.name).toBe('Cedar House')
  expect(tiedReversed.staging.snapshot().part2.locationPlan.locations).toEqual(tied.staging.snapshot().part2.locationPlan.locations)
})

it('uses hotel when an accommodation is present and address otherwise, and never airport', async () => {
  const run = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: '   ', address: '1 Lane' }),
    booking({ date: '2026-01-02', origin: 'North Field', destination: 'North Field', accommodation: 'North Field', address: 'Airport Road' }),
    booking({ date: '2026-01-03', origin: 'North Field', destination: 'South Town', address: 'North-Field' }),
  ])
  expect(run.staging.snapshot().part2.locationPlan.locations).toEqual([
    { name: '1 Lane', kind: 'address', address: '1 Lane', priceZone: 'South Town' },
  ])
  expect(run.staging.snapshot().part2.locationPlan.airportIata).toBe('NTH')
})

it('keeps the most frequent raw price zone beside the location and not in its text', async () => {
  const place = { origin: 'North Field', accommodation: 'Cedar House', address: '1 Lane' }
  const run = await listed([
    booking({ ...place, date: '2026-01-01', destination: 'Zone North' }),
    booking({ ...place, date: '2026-04-01', destination: 'Zone South' }),
    booking({ ...place, date: '2026-05-01', destination: 'Zone South' }),
  ])
  const location = run.staging.snapshot().part2.locationPlan.locations[0]
  expect(location).toEqual({ name: 'Cedar House', kind: 'hotel', address: '1 Lane', priceZone: 'Zone South' })
  expect(location?.name.includes('Zone')).toBe(false)
  expect(location?.address?.includes('Zone')).toBe(false)

  const tie = await listed([
    booking({ ...place, date: '2026-01-01', destination: 'Zone South' }),
    booking({ ...place, date: '2026-06-01', destination: 'Zone North' }),
  ])
  expect(tie.staging.snapshot().part2.locationPlan.locations[0]?.priceZone).toBe('Zone North')
})

it('asks the name group once when that location also shares an address', async () => {
  const run = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Birch Inn', address: '1 Lane' }),
    booking({ date: '2026-03-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '2 Market' }),
  ])
  const rows = readLocationReviewRows(listFile(run.staging.snapshot().part2))?.rows ?? []
  expect(rows.map(row => row.section)).toEqual(['needs-a-verdict', 'needs-a-verdict'])
  expect(rows.map(row => row.address).sort()).toEqual(['1 Lane', '2 Market'])
  expect(rows.every(row => row.name === 'Cedar House' && row.otherName === '')).toBe(true)
  expect(run.staging.snapshot().part2.locationPlan.locations.map(location => location.name).sort()).toEqual([
    'Birch Inn',
    'Cedar House, 1 Lane',
    'Cedar House, 2 Market',
  ])
})

it('lists a same-address pair for a merge and leaves it as two locations without a verdict', async () => {
  const run = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Birch Inn', address: '1 Lane' }),
  ])
  const csv = new TextDecoder().decode(listFile(run.staging.snapshot().part2))
  expect(csv).toContain('might-be-one-place')
  expect(run.result.report).toEqual([
    { class: 'report', reason: 'pair-kept-separate', record: 'location', rowId: 1 },
  ])
  expect(run.staging.snapshot().part2.locationPlan.locations.map(location => location.name).sort()).toEqual(['Birch Inn', 'Cedar House'])
})

it('applies a merge verdict and ignores an edited display column', async () => {
  const first = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Birch Inn', address: '1 Lane' }),
  ])
  const edited = withCells(listFile(first.staging.snapshot().part2), (rowId) => {
    if (rowId !== 1)
      return null
    return { name: 'Edited House', verdict: 'merge', survivingName: 'Kept Name', survivingAddress: '1 Lane', placeName: '' }
  })
  const second = await listed([
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Birch Inn', address: '1 Lane' }),
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' }),
  ], { reviewLists: [{ name: 'locations.csv', bytes: edited }] })
  expect(second.result.exitCode).toBe(0)
  expect(second.result.report).toEqual([])
  expect(second.staging.snapshot().part2.locationPlan.locations).toEqual([
    { name: 'Kept Name', kind: 'hotel', address: '1 Lane', priceZone: 'South Town' },
  ])
  expect(second.transport.requests).toEqual([])
})

it('disambiguates one name with several addresses when there is no verdict', async () => {
  const rows = [
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Harbour, South' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '2 Market, South' }),
  ]
  const run = await listed(rows)
  const reversed = await listed([...rows].reverse())
  const names = ['Cedar House, 1 Harbour', 'Cedar House, 2 Market']
  expect(run.staging.snapshot().part2.locationPlan.locations.map(location => location.name).sort()).toEqual(names)
  expect(reversed.staging.snapshot().part2.locationPlan.locations.map(location => location.name).sort()).toEqual(names)
  const csv = new TextDecoder().decode(listFile(run.staging.snapshot().part2))
  expect(csv).toContain('needs-a-verdict')
  expect(run.result.report).toEqual([])

  const sharedHead = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: 'South, 1' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: 'South, 2' }),
  ])
  expect(sharedHead.staging.snapshot().part2.locationPlan.locations.map(location => location.name).sort()).toEqual([
    'Cedar House, South, 1',
    'Cedar House, South, 2',
  ])
})

it('accepts one place, or different place names, for one name with several addresses', async () => {
  const bookings = [
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Harbour, South' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '2 Market, South' }),
  ]
  const first = await listed(bookings)
  const onePlace = withCells(listFile(first.staging.snapshot().part2), () => ({
    verdict: 'one',
    survivingName: 'Cedar House',
    survivingAddress: '1 Harbour, South',
    placeName: '',
  }))
  const merged = await listed(bookings, { reviewLists: [{ name: 'locations.csv', bytes: onePlace }] })
  expect(merged.staging.snapshot().part2.locationPlan.locations).toEqual([
    { name: 'Cedar House', kind: 'hotel', address: '1 Harbour, South', priceZone: 'South Town' },
  ])

  const named = withCells(listFile(first.staging.snapshot().part2), (_rowId, section, _name) => {
    if (section !== 'needs-a-verdict')
      return null
    const table = readLocationReviewRows(listFile(first.staging.snapshot().part2))
    const row = table?.rows.find(item => item.rowId === String(_rowId))
    return {
      verdict: 'different',
      survivingName: '',
      survivingAddress: '',
      placeName: row?.address === '1 Harbour, South' ? 'Harbour House' : 'Market House',
    }
  })
  const split = await listed(bookings, { reviewLists: [{ name: 'locations.csv', bytes: named }] })
  expect(split.staging.snapshot().part2.locationPlan.locations.map(location => location.name).sort()).toEqual([
    'Harbour House',
    'Market House',
  ])
})

it('lists pairs that differ only by a number for information and keeps them apart', async () => {
  const run = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: 'Street 1' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: 'Street 2' }),
  ])
  const csv = new TextDecoder().decode(listFile(run.staging.snapshot().part2))
  expect(csv).toContain('number-only')
  expect(csv).not.toContain('might-be-one-place')
  expect(csv).not.toContain('needs-a-verdict')
  expect(run.result.report).toEqual([
    { class: 'report', reason: 'pair-kept-separate', record: 'location', rowId: 1 },
  ])
  expect(run.staging.snapshot().part2.locationPlan.locations.map(location => location.name).sort()).toEqual([
    'Cedar House, Street 1',
    'Cedar House, Street 2',
  ])
})

it('reports a list written by the previous rules as stale and leaves the file', async () => {
  const bookings = [
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' }),
  ]
  const first = await listed(bookings)
  const original = listFile(first.staging.snapshot().part2)
  // location-rules-2 hashed the export and that version, and nothing else.
  const previous = createHash('sha256').update(exportBytes).update('\nlocation-rules-2').digest('hex')
  const stale = withCells(original, () => null, previous)
  const refused = await listed(bookings, { reviewLists: [{ name: 'locations.csv', bytes: stale }] })
  expect(refused.result).toMatchObject({ exitCode: 1, report: [{ class: 'stop', reason: 'review-list-mismatch', record: 'review-list' }] })
  expect(listFile(refused.staging.snapshot().part2)).toEqual(stale)
  expect(refused.staging.snapshot().part2.locationPlan.locations).toEqual([])
})

it('reports a list written for another airport list as stale and leaves the file', async () => {
  const bookings = [
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' }),
  ]
  const first = await listed(bookings)
  const returned = listFile(first.staging.snapshot().part2)
  const refused = await listed(
    bookings,
    { reviewLists: [{ name: 'locations.csv', bytes: returned }] },
    { iata: 'WST', spellings: ['West Strip'] },
  )
  expect(refused.result.report).toEqual([
    { class: 'stop', reason: 'review-list-mismatch', record: 'review-list' },
  ])
  expect(listFile(refused.staging.snapshot().part2)).toEqual(returned)
})

it('treats only the spellings in the airports file as the airport', async () => {
  const run = await listed([
    booking({ date: '2026-01-01', origin: 'North Field', destination: 'South Town', accommodation: 'North Field', address: 'Airport Road' }),
  ], {}, { iata: 'WST', spellings: ['West Strip'] })
  expect(run.staging.snapshot().part2.locationPlan).toEqual({
    airportIata: null,
    locations: [
      { name: 'North Field', kind: 'hotel', address: 'Airport Road', priceZone: 'South Town' },
    ],
  })
  expect(run.transport.requests).toEqual([])
})

it('stops on a stale list and on an invalid verdict, and does not replace the file', async () => {
  const bookings = [
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Birch Inn', address: '1 Lane' }),
  ]
  const first = await listed(bookings)
  const original = listFile(first.staging.snapshot().part2)
  const stale = withCells(original, () => null, 'a'.repeat(64))
  const refused = await listed(bookings, { reviewLists: [{ name: 'locations.csv', bytes: stale }] })
  expect(refused.result).toMatchObject({ exitCode: 1, report: [{ class: 'stop', reason: 'review-list-mismatch', record: 'review-list' }] })
  expect(listFile(refused.staging.snapshot().part2)).toEqual(stale)
  expect(refused.staging.snapshot().part2.locationPlan.locations).toEqual([])

  const invalid = withCells(original, rowId => rowId === 1 ? { verdict: 'join', survivingName: '', survivingAddress: '', placeName: '' } : null)
  const stopped = await listed(bookings, { reviewLists: [{ name: 'locations.csv', bytes: invalid }] })
  expect(stopped.result.report).toEqual([
    { class: 'stop', reason: 'verdict-invalid', record: 'review-list', rowId: 1 },
  ])
  expect(listFile(stopped.staging.snapshot().part2)).toEqual(invalid)
  expect(JSON.stringify(stopped.result.report)).not.toContain('join')
  expect(JSON.stringify(stopped.result.report)).not.toContain('Cedar House')
})

it('stops when a resolved name or address is over the route limit, without repeating it', async () => {
  const longName = 'N'.repeat(LOCATION_NAME_MAX_LENGTH + 1)
  const named = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: longName, address: '1 Lane' }),
  ])
  expect(named.result.exitCode).toBe(1)
  expect(named.result.report).toEqual([
    { class: 'stop', reason: 'route-limit', record: 'location', field: 'name', fault: 'too-long' },
  ])
  expect(JSON.stringify(named.result.report)).not.toContain(longName)
  expect(named.staging.snapshot().part2.locationPlan.locations).toEqual([])

  const longAddress = 'A'.repeat(LOCATION_ADDRESS_MAX_LENGTH + 1)
  const addressed = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: longAddress }),
  ])
  expect(addressed.result.report).toEqual([
    { class: 'stop', reason: 'route-limit', record: 'location', field: 'address', fault: 'too-long' },
  ])
  expect(JSON.stringify(addressed.result.report)).not.toContain(longAddress)
})

it('carries a fingerprint of the export bytes, the rules version, and the airport list', async () => {
  const bookings = [
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' }),
  ]
  const run = await listed(bookings)
  // 'North Field' normalises to this spelling. The hash is the spec's, not a call back into the rules.
  const expected = createHash('sha256').update(exportBytes).update(`\n${LOCATION_RULES_VERSION}\nNTH\nnorth field`).digest('hex')
  const table = readLocationReviewRows(listFile(run.staging.snapshot().part2))
  expect(table?.fingerprint).toBe(expected)

  const reversed = { iata: 'NTH', spellings: ['West Strip', 'North Field'] as const }
  const forward = { iata: 'NTH', spellings: ['North Field', 'West Strip'] as const }
  const left = await listed(bookings, {}, reversed)
  const right = await listed(bookings, {}, forward)
  const shared = createHash('sha256').update(exportBytes).update(`\n${LOCATION_RULES_VERSION}\nNTH\nnorth field\nwest strip`).digest('hex')
  expect(readLocationReviewRows(listFile(left.staging.snapshot().part2))?.fingerprint).toBe(shared)
  expect(readLocationReviewRows(listFile(right.staging.snapshot().part2))?.fingerprint).toBe(shared)

  const sameLabel = await listed(bookings, {}, { iata: 'nth', spellings: ['North-Field', 'NORTH FIELD'] })
  expect(readLocationReviewRows(listFile(sameLabel.staging.snapshot().part2))?.fingerprint).toBe(expected)

  const other = await listed([
    booking({ date: '2026-01-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: '1 Lane' }),
  ], { exportBytes: Uint8Array.from([1]) })
  const otherTable = readLocationReviewRows(listFile(other.staging.snapshot().part2))
  expect(otherTable?.fingerprint).not.toBe(expected)
})

it('reads a semicolon list and refuses a verdict on an information row', async () => {
  const bookings = [
    booking({ date: '2026-01-01', origin: 'North Field', destination: 'West Town', accommodation: 'West House', address: '3 Lane' }),
    booking({ date: '2026-02-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: 'Street 1' }),
    booking({ date: '2026-03-01', origin: 'North Town', destination: 'South Town', accommodation: 'Cedar House', address: 'Street 2' }),
  ]
  const first = await listed(bookings)
  expect(first.staging.snapshot().part2.locationPlan.locations.find(location => location.name === 'West House')?.priceZone).toBe('West Town')
  const semi = new TextEncoder().encode(new TextDecoder().decode(listFile(first.staging.snapshot().part2)).replaceAll(',', ';'))
  const table = readLocationReviewRows(semi)
  const info = table?.rows.find(row => row.section === 'number-only')
  expect(info).toBeDefined()
  const invalid = withCells(semi, rowId => rowId === Number(info?.rowId)
    ? { verdict: 'merge', survivingName: 'Cedar House', survivingAddress: 'Street 1', placeName: '' }
    : null)
  const stopped = await listed(bookings, { reviewLists: [{ name: 'locations.csv', bytes: invalid }] })
  expect(stopped.result.report).toEqual([
    { class: 'stop', reason: 'verdict-invalid', record: 'review-list', rowId: Number(info?.rowId) },
  ])
  expect(stopped.transport.requests).toEqual([])
})

it('writes an empty plan and a fingerprinted list when the export has no place', async () => {
  const run = await listed([])
  expect(run.result).toEqual({ exitCode: 0, message: '', report: [] })
  expect(run.staging.snapshot().part2.locationPlan).toEqual({ airportIata: null, locations: [] })
  expect(readLocationReviewRows(listFile(run.staging.snapshot().part2))?.rows).toEqual([])
  expect(run.transport.requests).toEqual([])
})

it('does not write a list when the export shape is a stop', async () => {
  const transport = fakeTransport(() => ({ status: 500, headers: {}, body: null }))
  const staging = fakeStagingStore({ part2: { ...emptyPart2(), exportBytes } })
  const before = staging.snapshot()
  const result = await runLegacyImport(['list', '--airports', inventedAirportsFile], fakePorts({
    transport: transport.transport,
    exportSource: fakeExportSource({ ok: false, lines: [exportShapeStop({ fault: 'invalid' })] }),
    staging: staging.store,
  }))
  expect(result).toMatchObject({ exitCode: 1, report: [{ reason: 'export-shape', fault: 'invalid' }] })
  expect(transport.requests).toEqual([])
  expect(staging.snapshot()).toEqual(before)
})
