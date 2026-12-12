import type { BusinessPartnerReviewRow } from '../business-partner-review-list'
import type { BookingRow, BusinessPartnerRow } from '../export-model'
import type { Part2 } from '../ports'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { BILLING_ADDRESS_MAX_LENGTH, CLIENT_NAME_MAX_LENGTH, CLIENT_NOTE_MAX_LENGTH, DRIVER_EMAIL_MAX_LENGTH, DRIVER_PHONE_MAX_LENGTH, parseClientBillingSave, parseClientNoteSave, parseCreateClient, parseCreatePartner } from '../../../shared/index'
import { BUSINESS_PARTNER_REVIEW_LIST, readBusinessPartnerReviewRows, writeBusinessPartnerReviewRows } from '../business-partner-review-list'
import { BUSINESS_PARTNER_RULES_VERSION } from '../business-partner-rules'
import { emptyPart2, fakeExportSource, fakePorts, fakeStagingStore, fakeTerminal, fakeTransport } from '../fakes'
import { inventedAirportsFile } from '../invented-airports'
import { emptyClientPartnerPlan } from '../ports'
import { runLegacyImport } from '../run'

/**
 * Seam: one list-mode run through the ports. Names, phones, and emails
 * are invented. Expected note lines are the labels the owner fixed.
 */

const exportBytes = Uint8Array.from([4, 5, 6])
const validOib = '12345678903'
const phone = '+385 21 555'
const billingEmail = 'bills@cedar.test'
const operationalEmail = 'ops@cedar.test'

function booking(partnerId: string | null, id = 'booking-1'): BookingRow {
  return {
    bookingDate: '2026-01-01',
    bookingTime: null,
    bookingNumber: null,
    guest: null,
    nameOnBooking: null,
    origin: 'North Town',
    destination: 'South Town',
    passengers: null,
    status: null,
    priceEur: null,
    agency: null,
    issuer: null,
    guestEmail: null,
    guestPhone: null,
    flightNumber: null,
    address: '1 Lane',
    accommodation: 'Cedar House',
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
    partnerId,
    bookerKey: null,
    bookingId: id,
    systemStatus: null,
  }
}

function businessPartner(input: Partial<BusinessPartnerRow> & Pick<BusinessPartnerRow, 'name' | 'partnerId'>): BusinessPartnerRow {
  return {
    name: input.name,
    taxId: input.taxId ?? null,
    billingEmail: input.billingEmail ?? null,
    operationalEmails: input.operationalEmails ?? null,
    phone: input.phone ?? null,
    address: input.address ?? null,
    postcode: input.postcode ?? null,
    town: input.town ?? null,
    country: input.country ?? null,
    sourceType: input.sourceType ?? null,
    paymentTermDays: input.paymentTermDays ?? null,
    active: input.active ?? null,
    bookingsInExport: input.bookingsInExport ?? null,
    partnerId: input.partnerId,
  }
}

function complete(input: Partial<BusinessPartnerRow> & Pick<BusinessPartnerRow, 'name' | 'partnerId'>): BusinessPartnerRow {
  return businessPartner({
    taxId: validOib,
    address: '1 Lane',
    postcode: '10000',
    town: 'South Town',
    country: 'DE',
    billingEmail,
    phone,
    paymentTermDays: 14,
    ...input,
  })
}

async function listed(
  businessPartners: readonly BusinessPartnerRow[],
  bookings: readonly BookingRow[] = [booking('north-1')],
  part2: Partial<Part2> = {},
) {
  const transport = fakeTransport(() => ({ status: 500, headers: {}, body: null }))
  const terminal = fakeTerminal({ password: 'prompt-secret' })
  const staging = fakeStagingStore({
    part2: { ...emptyPart2(), exportBytes, ...part2 },
  })
  const result = await runLegacyImport(['list', '--airports', inventedAirportsFile], fakePorts({
    transport: transport.transport,
    exportSource: fakeExportSource({ ok: true, export: { bookers: [], bookings, businessPartners } }),
    staging: staging.store,
    terminal: terminal.terminal,
  }))
  return { result, transport, terminal, staging }
}

function partyFile(part2: Part2): Uint8Array {
  const file = part2.reviewLists.find(item => item.name === BUSINESS_PARTNER_REVIEW_LIST)
  if (file === undefined)
    throw new Error('missing review list')
  return file.bytes
}

function tableOf(part2: Part2): readonly BusinessPartnerReviewRow[] {
  return readBusinessPartnerReviewRows(partyFile(part2))?.rows ?? []
}

function withCells(bytes: Uint8Array, edit: (row: BusinessPartnerReviewRow) => Partial<BusinessPartnerReviewRow> | null): Uint8Array {
  const table = readBusinessPartnerReviewRows(bytes)
  if (table === null)
    throw new Error('review list')
  const rows = table.rows.map((row) => {
    const change = edit(row)
    return change === null ? row : { ...row, ...change, fingerprint: table.fingerprint }
  })
  return writeBusinessPartnerReviewRows(table.fingerprint, rows)
}

it('enters a booked row as an agency client and leaves every other row out', async () => {
  const run = await listed([
    complete({
      name: 'North Agency',
      partnerId: 'north-1',
      sourceType: 'B2C',
      active: 'Ne',
      bookingsInExport: 0,
      operationalEmails: operationalEmail,
      billingEmail: `  ${billingEmail}  `,
    }),
    businessPartner({
      name: 'South Supplies',
      partnerId: 'south-2',
      sourceType: 'B2B',
      bookingsInExport: 40,
      active: 'Da',
      phone,
      billingEmail,
    }),
  ], [booking(' north-1 ')])

  expect(run.transport.requests).toEqual([])
  expect(run.terminal.prompts).toEqual([])
  expect(run.result.exitCode).toBe(0)
  expect(run.result.report).toEqual([
    { class: 'report', reason: 'row-without-verdict', record: 'review-list', rowId: 2 },
  ])
  const plan = run.staging.snapshot().part2.clientPartnerPlan
  expect(plan.partners).toEqual([])
  expect(plan.clients).toEqual([{
    rowId: 1,
    name: 'North Agency',
    kind: 'agency',
    billing: {
      legalName: 'North Agency',
      country: 'HR',
      oib: validOib,
      vatId: null,
      address: '1 Lane, 10000, South Town',
      guestNameOnInvoice: false,
    },
    note: `Rok plaćanja: 14\nE-mail za račune:   ${billingEmail}  \nTelefon: ${phone}`,
  }])
  expect(run.staging.snapshot().part2.businessPartnerContacts).toEqual([
    {
      sourceKey: 'north-1',
      phone,
      billingEmail: `  ${billingEmail}  `,
      operationalEmail,
      paymentTerm: '14',
    },
    {
      sourceKey: 'south-2',
      phone,
      billingEmail,
      operationalEmail: '',
      paymentTerm: '',
    },
  ])
  const client = plan.clients[0]
  expect(client).toBeDefined()
  if (client === undefined)
    return
  expect(parseCreateClient({ name: client.name, kind: client.kind })).toMatchObject({ name: 'North Agency', kind: 'agency' })
  expect(client.billing && parseClientBillingSave(client.billing).country).toBe('HR')
  expect(client.note && parseClientNoteSave({ note: client.note }).note).toBe(client.note)
  expect(Object.keys(client).sort()).toEqual(['billing', 'kind', 'name', 'note', 'rowId'])

  const csv = new TextDecoder().decode(partyFile(run.staging.snapshot().part2))
  expect([...partyFile(run.staging.snapshot().part2).subarray(0, 3)]).toEqual([0xEF, 0xBB, 0xBF])
  expect(csv).toContain('legal_name')
  expect(csv).toContain('North Agency')
  expect(csv).toContain('HR')
  expect(csv).toContain('1 Lane, 10000, South Town')
  expect(csv).toContain(validOib)
  expect(csv).toContain('off')
  expect(csv).not.toContain(phone)
  expect(csv).not.toContain(billingEmail)
  expect(csv).not.toContain(operationalEmail)
  expect(csv).not.toContain('north-1')
  expect(csv).not.toContain('south-2')
  expect(csv).not.toContain('B2C')
  expect(csv).not.toContain('B2B')
  expect(JSON.stringify(run.result.report)).not.toContain(validOib)
  expect(JSON.stringify(run.result.report)).not.toContain(phone)
  expect(JSON.stringify(run.result.report)).not.toContain(billingEmail)
  expect(run.staging.snapshot().part2.locationPlan.locations).toEqual([
    { name: 'Cedar House', kind: 'hotel', address: '1 Lane', priceZone: 'South Town' },
  ])
})

it('keeps the same row ids when the sheet is reversed', async () => {
  const north = businessPartner({ name: 'North Agency', partnerId: 'id-b' })
  const south = businessPartner({ name: 'NORTH AGENCY', partnerId: 'id-a' })
  const forward = await listed([north, south], [])
  const reverse = await listed([south, north], [])
  expect(tableOf(forward.staging.snapshot().part2).map(row => row.name)).toEqual(['NORTH AGENCY', 'North Agency'])
  expect(tableOf(reverse.staging.snapshot().part2).map(row => row.name)).toEqual(['NORTH AGENCY', 'North Agency'])
  expect(forward.result.report).toEqual(reverse.result.report)
})

it('applies a verdict and ignores an edited display column', async () => {
  const rows = [
    complete({ name: 'North Agency', partnerId: 'north-1' }),
    complete({ name: 'South Hotel', partnerId: 'south-2', operationalEmails: operationalEmail }),
  ]
  const first = await listed(rows, [booking('north-1'), booking('south-2', 'booking-2')])
  const edited = withCells(partyFile(first.staging.snapshot().part2), (row) => {
    if (row.name === 'North Agency')
      return { legalName: 'Edited Legal', verdict: 'out', clientKind: '' }
    return { name: 'Edited Hotel', verdict: 'both', clientKind: 'hotel' }
  })
  const second = await listed(rows, [booking('south-2', 'booking-2'), booking('north-1')], {
    reviewLists: [{ name: BUSINESS_PARTNER_REVIEW_LIST, bytes: edited }],
  })
  expect(second.result.exitCode).toBe(0)
  expect(second.result.report).toEqual([])
  const plan = second.staging.snapshot().part2.clientPartnerPlan
  expect(plan.clients).toEqual([{
    rowId: 2,
    name: 'South Hotel',
    kind: 'hotel',
    billing: {
      legalName: 'South Hotel',
      country: 'HR',
      oib: validOib,
      vatId: null,
      address: '1 Lane, 10000, South Town',
      guestNameOnInvoice: false,
    },
    note: `Rok plaćanja: 14\nE-mail za račune: ${billingEmail}\nTelefon: ${phone}`,
  }])
  expect(plan.partners).toEqual([{
    rowId: 2,
    name: 'South Hotel',
    phone,
    email: operationalEmail,
    note: 'Rok plaćanja: 14',
  }])
  const created = plan.partners[0]
  expect(created && parseCreatePartner({
    name: created.name,
    phone: created.phone,
    email: created.email,
    note: created.note,
  }).email).toBe(operationalEmail)
  expect(second.transport.requests).toEqual([])
})

it('uses the billing email for a partner when the operational email is blank', async () => {
  const first = await listed([
    businessPartner({ name: 'North Agency', partnerId: 'north-1', billingEmail, operationalEmails: '   ', paymentTermDays: 0, phone: '   ' }),
  ], [])
  const edited = withCells(partyFile(first.staging.snapshot().part2), () => ({ verdict: 'partner', clientKind: '' }))
  const second = await listed([
    businessPartner({ name: 'North Agency', partnerId: 'north-1', billingEmail, operationalEmails: '   ', paymentTermDays: 0, phone: '   ' }),
  ], [], { reviewLists: [{ name: BUSINESS_PARTNER_REVIEW_LIST, bytes: edited }] })
  expect(second.staging.snapshot().part2.clientPartnerPlan).toEqual({
    clients: [],
    partners: [{
      rowId: 1,
      name: 'North Agency',
      phone: null,
      email: billingEmail,
      note: 'Rok plaćanja: 0',
    }],
  })
  expect(second.result.report).toEqual([])
})

it('omits a blank note line and writes no billing for an individual or an incomplete row', async () => {
  const rows = [
    businessPartner({ name: 'North Agency', partnerId: 'north-1', phone, taxId: '12345678901', address: '1 Lane', postcode: '10000', town: 'South Town' }),
    complete({ name: 'South Hotel', partnerId: 'south-2', billingEmail: null, paymentTermDays: null }),
  ]
  const first = await listed(rows, [booking('north-1'), booking('south-2', 'booking-2')])
  const edited = withCells(partyFile(first.staging.snapshot().part2), (row) => {
    if (row.name !== 'South Hotel')
      return null
    return { verdict: 'client', clientKind: 'individual' }
  })
  const second = await listed(rows, [booking('north-1'), booking('south-2', 'booking-2')], {
    reviewLists: [{ name: BUSINESS_PARTNER_REVIEW_LIST, bytes: edited }],
  })
  expect(second.result.report).toEqual([
    { class: 'report', reason: 'client-without-billing', record: 'client', rowId: 1 },
    { class: 'report', reason: 'client-without-billing', record: 'client', rowId: 2 },
  ])
  const plan = second.staging.snapshot().part2.clientPartnerPlan
  expect(plan.clients.map(client => ({ rowId: client.rowId, kind: client.kind, billing: client.billing, note: client.note }))).toEqual([
    { rowId: 1, kind: 'agency', billing: null, note: `Telefon: ${phone}` },
    { rowId: 2, kind: 'individual', billing: null, note: `Telefon: ${phone}` },
  ])
  const shown = tableOf(second.staging.snapshot().part2)
  expect(shown.find(row => row.rowId === '1')?.legalName).toBe('')
  expect(shown.find(row => row.rowId === '1')?.oib).toBe('')
  expect(shown.find(row => row.rowId === '2')?.country).toBe('')
  expect(shown.find(row => row.rowId === '2')?.legalName).toBe('')
  expect(shown.find(row => row.rowId === '2')?.guestNameOnInvoice).toBe('')
  expect(JSON.stringify(second.result.report)).not.toContain('12345678901')
  expect(JSON.stringify(second.result.report)).not.toContain(phone)
})

it('stops when a verdict does not name what the row becomes, and leaves the file', async () => {
  const rows = [businessPartner({ name: 'North Agency', partnerId: 'north-1' })]
  const first = await listed(rows)
  const original = partyFile(first.staging.snapshot().part2)
  const edits = [
    { verdict: 'client', clientKind: '' },
    { verdict: 'partner', clientKind: 'agency' },
    { verdict: 'out', clientKind: 'hotel' },
    { verdict: 'both', clientKind: '' },
    { verdict: 'join', clientKind: '' },
  ]
  for (const edit of edits) {
    const bytes = withCells(original, () => edit)
    const stopped = await listed(rows, [booking('north-1')], {
      reviewLists: [{ name: BUSINESS_PARTNER_REVIEW_LIST, bytes }],
    })
    expect(stopped.result.report).toEqual([
      { class: 'stop', reason: 'verdict-invalid', record: 'review-list', rowId: 1 },
    ])
    expect(partyFile(stopped.staging.snapshot().part2)).toEqual(bytes)
    expect(stopped.staging.snapshot().part2.clientPartnerPlan).toEqual(emptyClientPartnerPlan())
    expect(JSON.stringify(stopped.result.report)).not.toContain(edit.verdict)
    expect(JSON.stringify(stopped.result.report)).not.toContain('North Agency')
  }
})

it('stops on a stale list and does not replace that file', async () => {
  const rows = [businessPartner({ name: 'North Agency', partnerId: 'north-1' })]
  const first = await listed(rows)
  const staleFingerprint = 'a'.repeat(64)
  const stale = writeBusinessPartnerReviewRows(staleFingerprint, tableOf(first.staging.snapshot().part2).map(row => ({
    ...row,
    fingerprint: staleFingerprint,
  })))
  const kept = [{ sourceKey: 'kept', phone: '1', billingEmail: '', operationalEmail: '', paymentTerm: '' }]
  const refused = await listed(rows, [booking('north-1')], {
    reviewLists: [{ name: BUSINESS_PARTNER_REVIEW_LIST, bytes: stale }],
    businessPartnerContacts: kept,
  })
  expect(refused.result).toMatchObject({
    exitCode: 1,
    report: [{ class: 'stop', reason: 'review-list-mismatch', record: 'review-list' }],
  })
  expect(partyFile(refused.staging.snapshot().part2)).toEqual(stale)
  expect(refused.staging.snapshot().part2.clientPartnerPlan).toEqual(emptyClientPartnerPlan())
  expect(refused.staging.snapshot().part2.businessPartnerContacts).toEqual(kept)
  expect(refused.transport.requests).toEqual([])
})

it('carries a fingerprint of the export bytes and the rules version', async () => {
  const run = await listed([businessPartner({ name: 'North Agency', partnerId: 'north-1' })])
  const expected = createHash('sha256').update(exportBytes).update(`\n${BUSINESS_PARTNER_RULES_VERSION}`).digest('hex')
  expect(readBusinessPartnerReviewRows(partyFile(run.staging.snapshot().part2))?.fingerprint).toBe(expected)
  const other = await listed([businessPartner({ name: 'North Agency', partnerId: 'north-1' })], [booking('north-1')], {
    exportBytes: Uint8Array.from([1]),
  })
  expect(readBusinessPartnerReviewRows(partyFile(other.staging.snapshot().part2))?.fingerprint).not.toBe(expected)
})

it('reads a semicolon list and a formula-like name back as text', async () => {
  const run = await listed([
    businessPartner({ name: '=North Agency', partnerId: 'north-1' }),
  ], [])
  const csv = new TextDecoder().decode(partyFile(run.staging.snapshot().part2))
  expect(csv).toContain('\'=North Agency')
  const semi = new TextEncoder().encode(csv.replaceAll(',', ';'))
  const read = readBusinessPartnerReviewRows(semi)
  expect(read?.rows[0]?.name).toBe('\'=North Agency')
  const edited = withCells(semi, () => ({ verdict: 'partner', clientKind: '' }))
  const second = await listed([
    businessPartner({ name: '=North Agency', partnerId: 'north-1' }),
  ], [], { reviewLists: [{ name: BUSINESS_PARTNER_REVIEW_LIST, bytes: edited }] })
  expect(second.staging.snapshot().part2.clientPartnerPlan.partners).toEqual([{
    rowId: 1,
    name: '=North Agency',
    phone: null,
    email: null,
    note: null,
  }])
  expect(second.result.exitCode).toBe(0)
})

it('stops when a composed body fails the route schema, without repeating the value', async () => {
  const longName = 'N'.repeat(CLIENT_NAME_MAX_LENGTH + 1)
  const named = await listed([
    complete({ name: longName, partnerId: 'north-1' }),
  ])
  expect(named.result.exitCode).toBe(1)
  expect(named.result.report).toEqual([
    { class: 'stop', reason: 'route-limit', record: 'client', rowId: 1, field: 'name', fault: 'too-long' },
    { class: 'stop', reason: 'route-limit', record: 'client', rowId: 1, field: 'legalName', fault: 'too-long' },
  ])
  expect(JSON.stringify(named.result.report)).not.toContain(longName)
  expect(named.staging.snapshot().part2.clientPartnerPlan).toEqual(emptyClientPartnerPlan())
  expect(named.staging.snapshot().part2.businessPartnerContacts).toEqual([{
    sourceKey: 'north-1',
    phone,
    billingEmail,
    operationalEmail: '',
    paymentTerm: '14',
  }])

  const longStreet = 'A'.repeat(BILLING_ADDRESS_MAX_LENGTH)
  const addressed = await listed([
    complete({ name: 'North Agency', partnerId: 'north-1', address: longStreet }),
  ])
  expect(addressed.result.report).toEqual([
    { class: 'stop', reason: 'route-limit', record: 'client', rowId: 1, field: 'address', fault: 'too-long' },
  ])
  expect(JSON.stringify(addressed.result.report)).not.toContain(longStreet)

  const longPhone = '1'.repeat(CLIENT_NOTE_MAX_LENGTH)
  const noted = await listed([
    complete({ name: 'North Agency', partnerId: 'north-1', phone: longPhone, billingEmail: null, paymentTermDays: null }),
  ])
  expect(noted.result.report).toEqual([
    { class: 'stop', reason: 'route-limit', record: 'client', rowId: 1, field: 'note', fault: 'too-long' },
  ])
  expect(JSON.stringify(noted.result.report)).not.toContain(longPhone)
  expect(new TextDecoder().decode(partyFile(noted.staging.snapshot().part2))).not.toContain(longPhone)
})

it('stops when a partner phone or email fails the route schema', async () => {
  const longEmail = 'b'.repeat(DRIVER_EMAIL_MAX_LENGTH + 1)
  const longPhone = '1'.repeat(DRIVER_PHONE_MAX_LENGTH + 1)
  const rows = [
    businessPartner({ name: 'Long Mail', partnerId: 'long-1', operationalEmails: longEmail }),
    businessPartner({ name: 'Mail Co', partnerId: 'mail-1', operationalEmails: 'not-an-email' }),
    businessPartner({ name: 'Phone Co', partnerId: 'phone-1', phone: longPhone }),
  ]
  const first = await listed(rows, [])
  const edited = withCells(partyFile(first.staging.snapshot().part2), () => ({ verdict: 'partner', clientKind: '' }))
  const stopped = await listed(rows, [], {
    reviewLists: [{ name: BUSINESS_PARTNER_REVIEW_LIST, bytes: edited }],
  })
  expect(stopped.result.report).toEqual([
    { class: 'stop', reason: 'route-limit', record: 'partner', rowId: 1, field: 'email', fault: 'too-long' },
    { class: 'stop', reason: 'route-limit', record: 'partner', rowId: 2, field: 'email', fault: 'invalid' },
    { class: 'stop', reason: 'route-limit', record: 'partner', rowId: 3, field: 'phone', fault: 'too-long' },
  ])
  expect(stopped.staging.snapshot().part2.clientPartnerPlan).toEqual(emptyClientPartnerPlan())
  const shown = JSON.stringify(stopped.result.report) + new TextDecoder().decode(partyFile(stopped.staging.snapshot().part2))
  expect(shown).not.toContain(longEmail)
  expect(shown).not.toContain('not-an-email')
  expect(shown).not.toContain(longPhone)
})

it('writes an empty plan and a fingerprinted list when the sheet has no row', async () => {
  const run = await listed([], [])
  expect(run.result).toEqual({ exitCode: 0, message: '', report: [] })
  expect(run.staging.snapshot().part2.clientPartnerPlan).toEqual(emptyClientPartnerPlan())
  expect(tableOf(run.staging.snapshot().part2)).toEqual([])
  expect(readBusinessPartnerReviewRows(partyFile(run.staging.snapshot().part2))?.fingerprint).toBeTruthy()
  expect(run.transport.requests).toEqual([])
})
