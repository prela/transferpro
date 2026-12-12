import type { Part2, TransportRequest, TransportResponse } from '../ports'
import { expect, it } from 'vitest'
import { emptyPart2, fakePorts, fakeStagingStore } from '../fakes'
import { HttpTransportError } from '../http-transport'
import { runLegacyImport } from '../run'

/**
 * Seam: one import-mode run through the ports, for Clients and Partners.
 * Names, the phone, the email, the OIB, and the note are invented.
 * The report is not allowed to contain them.
 */

const tenantId = '11111111-1111-4111-8111-111111111111'
const server = 'https://import.example.test'
const email = 'operator@example.test'
const password = 'from-the-prompt'
const argv = ['import', '--tenant', tenantId, '--server', server]

const airportId = '88888888-8888-4888-8888-888888888888'
const locationId = '99999999-9999-4999-8999-999999999999'
const partnerId = '77777777-7777-4777-8777-777777777777'
const clientId = '66666666-6666-4666-8666-666666666666'
const appearedId = '55555555-5555-4555-8555-555555555555'

const deskName = 'Cedar Desk'
const agencyName = 'Cedar Agency'
const deskPhone = '+385 21 555'
const deskEmail = 'ops@cedar.test'
const agencyOib = '12345678903'
const agencyNote = 'Rok plaćanja: 14'
const clerkName = 'Nia Clerk'

const billing = {
  legalName: agencyName,
  country: 'HR' as const,
  oib: agencyOib,
  vatId: null,
  address: '1 Lane, 10000, South Town',
  guestNameOnInvoice: false as const,
}

const desk = { rowId: 1, name: deskName, phone: deskPhone, email: deskEmail, note: agencyNote }
const agency = { rowId: 2, name: agencyName, kind: 'agency' as const, billing, note: agencyNote }

function part2(overrides: Partial<Part2> = {}): Part2 {
  return {
    ...emptyPart2(),
    locationPlan: { airportIata: 'NTH', locations: [] },
    clientPartnerPlan: { clients: [agency], partners: [desk] },
    ...overrides,
  }
}

function session(): TransportResponse {
  return {
    status: 200,
    headers: { 'x-request-id': 'req-session' },
    body: { tenantId, tenantName: 'North Yard', role: 'dispatcher' },
  }
}

function clientRow(id: string, name: string, kind: 'agency' | 'hotel' | 'individual' = 'agency') {
  return {
    id,
    name,
    kind,
    version: 0,
    changedAt: null,
    changedByName: null,
  }
}

function emptyBilling(id: string) {
  return {
    clientId: id,
    legalName: null,
    country: null,
    oib: null,
    vatId: null,
    address: null,
    guestNameOnInvoice: false,
    complete: false,
    version: null,
    changedAt: null,
    changedByName: null,
  }
}

function savedBilling(id: string) {
  return {
    clientId: id,
    ...billing,
    complete: true,
    version: 1,
    changedAt: '2026-04-01T00:00:00.000Z',
    changedByName: clerkName,
  }
}

function emptyNote(id: string) {
  return {
    clientId: id,
    note: null,
    version: null,
    changedAt: null,
    changedByName: null,
  }
}

function savedNote(id: string) {
  return {
    clientId: id,
    note: agencyNote,
    version: 1,
    changedAt: '2026-04-01T00:00:00.000Z',
    changedByName: clerkName,
  }
}

function scripted(options: {
  readonly part2?: Part2
  readonly heldPartners?: readonly { readonly id: string, readonly name: string, readonly archivedAt?: string | null }[]
  readonly heldClients?: readonly ReturnType<typeof clientRow>[]
  readonly billingVersion?: number | null
  readonly noteVersion?: number | null
  readonly loseClientCreate?: boolean
  readonly failBilling?: boolean
  readonly staleBilling?: boolean
  readonly appearOnClientRead?: number
}) {
  const requests: TransportRequest[] = []
  const clients = [...(options.heldClients ?? [])]
  const partners = [...(options.heldPartners ?? [])]
  let billingVersion = options.billingVersion ?? null
  let noteVersion = options.noteVersion ?? null
  let clientReads = 0
  let clientPosts = 0
  const staged = fakeStagingStore({ part2: options.part2 ?? part2() })
  return {
    requests,
    staged,
    transport: {
      async send(request: TransportRequest): Promise<TransportResponse> {
        requests.push(request)
        if (request.path === '/api/auth/sign-out')
          return { status: 200, headers: { 'x-request-id': 'req-out' }, body: null }
        if (request.path === '/api/auth/sign-in/email')
          return { status: 200, headers: {}, body: null }
        if (request.path === '/api/session')
          return session()
        if (request.method === 'GET' && request.path.startsWith('/api/locations')) {
          return {
            status: 200,
            headers: { 'x-request-id': 'req-locations' },
            body: {
              locations: [{
                id: airportId,
                name: 'North Field',
                kind: 'airport',
                address: null,
                iata: 'NTH',
                place: null,
                archivedAt: null,
                embedUrl: null,
              }],
            },
          }
        }
        if (request.method === 'GET' && request.path.startsWith('/api/partners')) {
          return {
            status: 200,
            headers: { 'x-request-id': 'req-partners' },
            body: {
              partners: partners.map(partner => ({
                id: partner.id,
                name: partner.name,
                phone: null,
                email: null,
                note: null,
                archivedAt: partner.archivedAt ?? null,
              })),
            },
          }
        }
        if (request.method === 'POST' && request.path === '/api/partners') {
          partners.push({ id: partnerId, name: deskName })
          return { status: 200, headers: { 'x-request-id': 'req-partner' }, body: { id: partnerId } }
        }
        if (request.method === 'GET' && request.path.split('?')[0] === '/api/clients') {
          clientReads += 1
          if (options.appearOnClientRead === clientReads)
            clients.push(clientRow(appearedId, agencyName, 'hotel'))
          return { status: 200, headers: { 'x-request-id': 'req-clients' }, body: { clients: [...clients] } }
        }
        if (request.method === 'POST' && request.path === '/api/clients') {
          clientPosts += 1
          if (options.loseClientCreate === true && clientPosts === 1) {
            clients.push(clientRow(clientId, agencyName))
            throw new HttpTransportError('network')
          }
          clients.push(clientRow(clientId, agencyName))
          return { status: 200, headers: { 'x-request-id': 'req-client' }, body: { id: clientId } }
        }
        if (request.method === 'POST' && request.path === '/api/locations') {
          return { status: 200, headers: { 'x-request-id': 'req-location' }, body: { id: locationId } }
        }
        const card = request.path.split('?')[0] ?? ''
        const id = card.split('/')[3] ?? clientId
        if (card.endsWith('/billing-details') && request.method === 'GET') {
          return {
            status: 200,
            headers: { 'x-request-id': 'req-billing' },
            body: billingVersion === null ? emptyBilling(id) : savedBilling(id),
          }
        }
        if (card.endsWith('/billing-details') && request.method === 'PUT') {
          if (options.failBilling === true)
            return { status: 500, headers: { 'x-request-id': 'req-billing-stop' }, body: { message: agencyName } }
          if (options.staleBilling === true)
            return { status: 409, headers: { 'x-request-id': 'req-billing-stale' }, body: { code: 'stale_save' } }
          billingVersion = 1
          return { status: 200, headers: { 'x-request-id': 'req-billing-put' }, body: savedBilling(id) }
        }
        if (card.endsWith('/note') && request.method === 'GET') {
          return {
            status: 200,
            headers: { 'x-request-id': 'req-note' },
            body: noteVersion === null ? emptyNote(id) : savedNote(id),
          }
        }
        if (card.endsWith('/note') && request.method === 'PUT') {
          noteVersion = 1
          return { status: 200, headers: { 'x-request-id': 'req-note-put' }, body: savedNote(id) }
        }
        return { status: 500, headers: { 'x-request-id': 'req-unexpected' }, body: null }
      },
    },
  }
}

async function runImport(options: Parameters<typeof scripted>[0] = {}) {
  const script = scripted(options)
  const result = await runLegacyImport(argv, fakePorts({
    transport: script.transport,
    staging: script.staged.store,
    terminal: {
      async promptEmail() {
        return email
      },
      async promptPassword() {
        return password
      },
      async promptPassphrase() {
        return ''
      },
      async promptPassphraseAgain() {
        return ''
      },
      async confirm() {
        return true
      },
      printReport() {},
    },
  }))
  return { result, ...script }
}

function quiet(report: unknown): void {
  const text = JSON.stringify(report)
  expect(text).not.toContain(deskName)
  expect(text).not.toContain(agencyName)
  expect(text).not.toContain(deskPhone)
  expect(text).not.toContain(deskEmail)
  expect(text).not.toContain(agencyOib)
  expect(text).not.toContain(agencyNote)
  expect(text).not.toContain(clerkName)
  expect(text).not.toContain('North Field')
  expect(text).not.toContain('NTH')
  expect(text).not.toContain(password)
  expect(text).not.toContain(email)
}

function paths(requests: readonly TransportRequest[]): string[] {
  return requests.map(request => `${request.method} ${request.path}`)
}

it('writes a Location, then a Partner, then a Client create, billing details, and note', async () => {
  const ran = await runImport({
    part2: part2({
      locationPlan: {
        airportIata: 'NTH',
        locations: [{ name: 'Cedar Annex', kind: 'hotel', address: '2 Mill Road', priceZone: 'zone-cedar' }],
      },
    }),
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([])
  expect(paths(ran.requests)).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'GET /api/locations?includeArchived=true',
    'GET /api/partners?includeArchived=true',
    'GET /api/clients',
    'POST /api/locations',
    'POST /api/partners',
    'GET /api/clients',
    'POST /api/clients',
    `GET /api/clients/${clientId}/billing-details`,
    `PUT /api/clients/${clientId}/billing-details`,
    `GET /api/clients/${clientId}/note`,
    `PUT /api/clients/${clientId}/note`,
    'GET /api/locations?includeArchived=true',
    'GET /api/partners?includeArchived=true',
    'GET /api/clients',
    'POST /api/auth/sign-out',
  ])
  const writes = ran.requests.filter(request => request.method !== 'GET' && !request.path.startsWith('/api/auth/'))
  expect(writes.every(request => request.expectedTenantId === tenantId)).toBe(true)
  expect(ran.requests.filter(request => request.method === 'GET').every(request => request.expectedTenantId === undefined)).toBe(true)
  expect(ran.staged.snapshot().part2.map).toEqual([
    { record: 'location', transferproId: locationId, sourceKey: 'cedar annex\n2 mill road' },
    { record: 'partner', transferproId: partnerId, sourceKey: 'cedar desk' },
    { record: 'client', transferproId: clientId, sourceKey: 'cedar agency\nagency' },
  ])
  expect(ran.staged.snapshot().part1.map(record => record.record)).toEqual(['location', 'partner', 'client'])
  expect(ran.staged.snapshot().part1.filter(record => record.record !== 'location').every(record => record.priceZone === '')).toBe(true)
  const billingPut = writes.find(request => request.path.endsWith('/billing-details'))
  expect(billingPut?.body).toEqual(billing)
  expect(JSON.stringify(billingPut?.body)).not.toContain('version')
  quiet(ran.result.report)
})

it('stops before the Client create when the same normalised name has appeared', async () => {
  const ran = await runImport({ appearOnClientRead: 2 })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'name-conflict',
    record: 'client',
    transferproId: appearedId,
  }])
  expect(paths(ran.requests).filter(path => path.startsWith('POST /api/clients'))).toEqual([])
  expect(paths(ran.requests).some(path => path.includes('/billing-details'))).toBe(false)
  expect(ran.staged.snapshot().part2.map.map(entry => entry.record)).toEqual(['partner'])
  quiet(ran.result.report)
})

it('finishes only the missing Client steps on a resume, and does not create the Client again', async () => {
  const ran = await runImport({
    part2: part2({
      target: { tenantId, server },
      map: [{ record: 'client', transferproId: clientId, sourceKey: 'cedar agency\nagency' }],
      clientPartnerPlan: { clients: [agency], partners: [] },
    }),
    heldClients: [clientRow(clientId, agencyName)],
    noteVersion: 1,
  })

  expect(ran.result.exitCode).toBe(0)
  expect(paths(ran.requests).filter(path => path.startsWith('POST /api/clients'))).toEqual([])
  expect(paths(ran.requests)).toContain(`PUT /api/clients/${clientId}/billing-details`)
  expect(paths(ran.requests).some(path => path.startsWith('PUT') && path.endsWith('/note'))).toBe(false)
  expect(ran.result.report).toEqual([{
    class: 'report',
    reason: 'note-already-present',
    record: 'client',
    rowId: 2,
    transferproId: clientId,
  }])
  quiet(ran.result.report)
})

it('leaves an adopted Client untouched, including billing details and the note', async () => {
  const ran = await runImport({
    part2: part2({
      clientPartnerPlan: { clients: [agency], partners: [] },
    }),
    heldClients: [clientRow(clientId, 'CEDAR AGENCY')],
    billingVersion: 1,
  })

  expect(ran.result.exitCode).toBe(0)
  expect(paths(ran.requests).filter(path => path.startsWith('POST /api/clients'))).toEqual([])
  expect(paths(ran.requests).some(path => path.startsWith('PUT'))).toBe(false)
  expect(paths(ran.requests).some(path => path.includes('/billing-details') || path.endsWith('/note'))).toBe(false)
  expect(ran.staged.snapshot().part2.map).toEqual([])
  expect(ran.result.report).toEqual([
    { class: 'report', reason: 'record-adopted', record: 'client', transferproId: clientId },
  ])
  quiet(ran.result.report)
})

it('reports a 409 on billing details and still writes the note', async () => {
  const ran = await runImport({ staleBilling: true, part2: part2({ clientPartnerPlan: { clients: [agency], partners: [] } }) })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([{
    class: 'report',
    reason: 'billing-already-present',
    record: 'client',
    rowId: 2,
    transferproId: clientId,
  }])
  expect(paths(ran.requests)).toContain(`PUT /api/clients/${clientId}/note`)
  quiet(ran.result.report)
})

it('looks up a Client when the create answer is lost, and does not create it again', async () => {
  const ran = await runImport({
    loseClientCreate: true,
    part2: part2({ clientPartnerPlan: { clients: [agency], partners: [] } }),
  })

  expect(ran.result.exitCode).toBe(0)
  expect(paths(ran.requests).filter(path => path === 'POST /api/clients')).toHaveLength(1)
  expect(ran.staged.snapshot().part2.map).toEqual([
    { record: 'client', transferproId: clientId, sourceKey: 'cedar agency\nagency' },
  ])
  expect(ran.result.report).toEqual([])
  quiet(ran.result.report)
})

it('stops between a Client\'s steps and skips the closing look', async () => {
  const ran = await runImport({
    failBilling: true,
    part2: part2({ clientPartnerPlan: { clients: [agency], partners: [] } }),
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'client',
    status: 500,
    requestId: 'req-billing-stop',
  }])
  expect(paths(ran.requests).some(path => path.endsWith('/note'))).toBe(false)
  expect(paths(ran.requests).filter(path => path.startsWith('GET /api/partners'))).toHaveLength(1)
  expect(ran.staged.snapshot().part2.map).toEqual([
    { record: 'client', transferproId: clientId, sourceKey: 'cedar agency\nagency' },
  ])
  quiet(ran.result.report)
})

it('reports a Client with no billing details and does not send a billing request', async () => {
  const ran = await runImport({
    part2: part2({
      clientPartnerPlan: {
        clients: [{ rowId: 4, name: 'Walk In', kind: 'individual', billing: null, note: null }],
        partners: [],
      },
    }),
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([{
    class: 'report',
    reason: 'client-without-billing',
    record: 'client',
    rowId: 4,
  }])
  expect(paths(ran.requests).some(path => path.includes('/billing-details') || path.endsWith('/note'))).toBe(false)
  expect(JSON.stringify(ran.result.report)).not.toContain('Walk In')
})

it('reports a same-name Client this run did not create or adopt', async () => {
  const ran = await runImport({
    part2: part2({ clientPartnerPlan: { clients: [agency], partners: [] } }),
    appearOnClientRead: 3,
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([{
    class: 'report',
    reason: 'same-name-after-import',
    record: 'client',
    transferproId: appearedId,
  }])
  quiet(ran.result.report)
})
