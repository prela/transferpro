import type { Part2, TransportRequest, TransportResponse } from '../ports'
import { expect, it } from 'vitest'
import { LOCATION_ADDRESS_MAX_LENGTH, LOCATION_NAME_MAX_LENGTH } from '../../../shared/index'
import { parseLegacyImportArgs } from '../args'
import { emptyPart2, fakePorts, fakeStagingStore, fakeTransport } from '../fakes'
import { HttpTransportError } from '../http-transport'
import { CheckConfigError } from '../operator-error'
import { finishMode, runLegacyImport } from '../run'
import { createTerminal, reportScreen } from '../terminal'
import { runCheck } from './check'

/**
 * Seam: one check-mode run through the ports. The session body carries an
 * email and a Tenant name so the test can see that neither reaches the
 * report. The password comes from the prompt, not from the environment.
 */

const tenantId = '11111111-1111-4111-8111-111111111111'
const otherId = '33333333-3333-4333-8333-333333333333'
const demoId = 'd2170000-0000-4000-8000-000000000001'
const server = 'https://import.example.test'
const email = 'operator@example.test'
const password = 'from-the-prompt'
const tenantName = 'North Yard'
const sessionMail = 'session-mail@example.test'

const argv = ['check', '--tenant', tenantId, '--server', server]

function session(role: string, active = tenantId): TransportResponse {
  return {
    status: 200,
    headers: { 'x-request-id': 'req-session' },
    body: {
      tenantId: active,
      tenantName,
      role,
      email: sessionMail,
    },
  }
}

function scripted(responses: readonly TransportResponse[], locations: readonly unknown[] = []) {
  let index = 0
  const transport = fakeTransport(async (request) => {
    if (request.path === '/api/auth/sign-out')
      return { status: 200, headers: { 'x-request-id': 'req-out' }, body: null }
    if (request.path.startsWith('/api/locations'))
      return { status: 200, headers: { 'x-request-id': 'req-locations' }, body: { locations } }
    if (request.path.startsWith('/api/partners'))
      return { status: 200, headers: { 'x-request-id': 'req-partners' }, body: { partners: [] } }
    if (request.path.startsWith('/api/clients'))
      return { status: 200, headers: { 'x-request-id': 'req-clients' }, body: { clients: [] } }
    const response = responses[index]
    index += 1
    return response ?? { status: 500, headers: { 'x-request-id': 'req-missing' }, body: null }
  })
  const seen: Array<{ tenantName: string, role: string }> = []
  const prompts: string[] = []
  return {
    transport,
    prompts,
    seen,
    terminal: {
      async promptEmail() {
        prompts.push('email')
        return email
      },
      async promptPassword() {
        prompts.push('password')
        return password
      },
      async promptPassphrase() {
        return ''
      },
      async promptPassphraseAgain() {
        return ''
      },
      async confirm(input: { readonly tenantName: string, readonly role: string }) {
        prompts.push('confirm')
        seen.push(input)
        return true
      },
      printReport() {},
    },
  }
}

async function run(responses: readonly TransportResponse[], options?: {
  readonly confirm?: boolean
  readonly args?: string[]
  readonly envPassword?: string
  readonly part2?: Part2
  readonly locations?: readonly unknown[]
}) {
  const staged = fakeStagingStore(options?.part2 === undefined ? undefined : { part2: options.part2 })
  const parts = scripted(responses, options?.locations)
  if (options?.confirm === false) {
    parts.terminal.confirm = async (input) => {
      parts.prompts.push('confirm')
      parts.seen.push(input)
      return false
    }
  }
  if (options?.envPassword !== undefined)
    process.env.LEGACY_IMPORT_PASSWORD = options.envPassword
  try {
    const result = await runLegacyImport(options?.args ?? argv, fakePorts({
      transport: parts.transport.transport,
      staging: staged.store,
      terminal: parts.terminal,
    }))
    return { result, requests: parts.transport.requests, prompts: parts.prompts, seen: parts.seen, staged }
  }
  finally {
    delete process.env.LEGACY_IMPORT_PASSWORD
  }
}

function paths(requests: readonly TransportRequest[]): string[] {
  return requests.map(request => `${request.method} ${request.path}`)
}

/** A live airport the check can find. Invented. The code stays off the report. */
const airportId = '88888888-8888-4888-8888-888888888888'
const airportCode = 'NTH'

function foundAirport() {
  return catalogueLocation({
    id: airportId,
    name: 'North Field',
    address: null,
    kind: 'airport',
    iata: airportCode,
  })
}

it('signs in from the prompt, confirms the Tenant and the role, signs out, and writes nothing', async () => {
  // A blank code is a stop. This run names a live airport so the check can finish.
  const ready = {
    part2: {
      ...emptyPart2(),
      locationPlan: { airportIata: airportCode, locations: [] },
    },
    locations: [foundAirport()],
  }
  const dispatcher = await run([
    { status: 200, headers: {}, body: { email: sessionMail } },
    session('dispatcher'),
  ], ready)
  expect(dispatcher.result).toEqual({ exitCode: 0, message: '', report: [] })
  expect(dispatcher.prompts).toEqual(['email', 'password', 'confirm'])
  expect(dispatcher.seen).toEqual([{ tenantName, role: 'dispatcher' }])
  expect(paths(dispatcher.requests)).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'GET /api/locations?includeArchived=true',
    'GET /api/partners?includeArchived=true',
    'GET /api/clients',
    'POST /api/auth/sign-out',
  ])
  expect(dispatcher.requests[0]?.body).toEqual({ email, password: 'from-the-prompt' })
  expect(JSON.stringify(dispatcher.result)).not.toContain(password)
  expect(JSON.stringify(dispatcher.result)).not.toContain(sessionMail)
  expect(JSON.stringify(dispatcher.result)).not.toContain(tenantName)
  expect(JSON.stringify(dispatcher.result)).not.toContain(airportCode)
  expect(JSON.stringify(dispatcher.result)).not.toContain('North Field')
  expect(dispatcher.staged.snapshot().part1).toEqual([])
  expect(dispatcher.requests.some(request => request.expectedTenantId !== undefined)).toBe(false)

  const admin = await run([
    { status: 200, headers: {}, body: null },
    session('admin'),
  ], ready)
  expect(admin.result.exitCode).toBe(0)
  expect(admin.seen).toEqual([{ tenantName, role: 'admin' }])
})

it('does not read the password from the environment', async () => {
  const ran = await run([
    { status: 200, headers: {}, body: null },
    session('dispatcher'),
  ], { envPassword: 'from-the-environment' })
  expect(ran.requests[0]?.body).toEqual({ email, password: 'from-the-prompt' })
  expect(JSON.stringify(ran.requests)).not.toContain('from-the-environment')
})

it('stops when the operator does not confirm, and still signs out', async () => {
  const ran = await run([
    { status: 200, headers: {}, body: null },
    session('dispatcher'),
  ], { confirm: false })
  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'confirmation-refused',
    record: 'tenant',
    requestId: 'req-session',
  }])
  expect(paths(ran.requests).at(-1)).toBe('POST /api/auth/sign-out')
  expect(JSON.stringify(ran.result)).not.toContain(tenantName)
})

it('stops on 409 with the membership sentence, and signs out', async () => {
  const screen: string[] = []
  const transport = fakeTransport(async (request) => {
    if (request.path === '/api/auth/sign-out')
      return { status: 200, headers: {}, body: null }
    if (request.path === '/api/session') {
      return {
        status: 409,
        headers: {},
        body: { statusCode: 409, message: 'Conflict', request_id: 'req-409' },
      }
    }
    return { status: 200, headers: {}, body: { email, password } }
  })
  const terminal = createTerminal({
    async readLine(prompt) {
      screen.push(prompt)
      return email
    },
    async readSecret(prompt) {
      screen.push(prompt)
      return password
    },
    write(text) {
      screen.push(text)
    },
  })
  const result = await runLegacyImport(argv, fakePorts({ transport: transport.transport, terminal }))
  expect(result.exitCode).toBe(1)
  expect(result.report).toEqual([{
    class: 'stop',
    reason: 'no-active-tenant',
    record: 'session',
    status: 409,
    requestId: 'req-409',
  }])
  expect(screen.join('')).toContain('The operator\'s account must be a Member of the target Tenant only.')
  expect(screen.join('')).not.toContain(password)
  expect(screen.join('')).not.toContain(email)
  expect(paths(transport.requests)).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'POST /api/auth/sign-out',
  ])
})

it('stops when the active Tenant, the role, or the demo Tenant is wrong', async () => {
  const mismatch = await run([
    { status: 200, headers: {}, body: null },
    session('dispatcher', otherId),
  ])
  expect(mismatch.result.report[0]).toMatchObject({ reason: 'active-tenant-mismatch', record: 'tenant' })
  expect(mismatch.prompts).not.toContain('confirm')
  expect(paths(mismatch.requests).at(-1)).toBe('POST /api/auth/sign-out')

  const driver = await run([
    { status: 200, headers: {}, body: null },
    session('driver'),
  ])
  expect(driver.result.report[0]).toMatchObject({ reason: 'role-refused', record: 'session' })
  expect(driver.prompts).not.toContain('confirm')

  const demo = await run([
    { status: 200, headers: {}, body: null },
    session('dispatcher', demoId),
  ], { args: ['check', '--tenant', demoId, '--server', server] })
  expect(demo.result.report[0]).toMatchObject({ reason: 'demo-tenant', record: 'tenant' })
  expect(demo.prompts).not.toContain('confirm')
  expect(JSON.stringify(demo.result)).not.toContain(tenantName)
})

it('reports a failed request by its status and request id, and signs out once sign-in was sent', async () => {
  const refused = await run([{
    status: 401,
    headers: { 'x-request-id': 'req-401' },
    body: { message: 'Invalid email or password', request_id: 'req-401' },
  }])
  expect(refused.result.exitCode).toBe(1)
  expect(refused.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'session',
    status: 401,
    requestId: 'req-401',
  }])
  expect(paths(refused.requests)).toEqual([
    'POST /api/auth/sign-in/email',
    'POST /api/auth/sign-out',
  ])
  expect(JSON.stringify(refused.result)).not.toContain('Invalid email')
  expect(JSON.stringify(refused.result)).not.toContain(password)

  const offline = fakeTransport(async () => {
    throw new HttpTransportError('network')
  })
  const offlineParts = scripted([])
  const offlineResult = await runLegacyImport(argv, fakePorts({
    transport: offline.transport,
    terminal: offlineParts.terminal,
  }))
  expect(offlineResult.report[0]).toMatchObject({ reason: 'request-failed', record: 'session' })
  expect(offline.requests.map(request => request.path)).toEqual([
    '/api/auth/sign-in/email',
    '/api/auth/sign-out',
  ])

  const broken = await run([
    { status: 200, headers: {}, body: null },
    { status: 500, headers: { 'x-request-id': 'req-500' }, body: { request_id: 'req-500' } },
  ])
  expect(broken.result.report[0]).toMatchObject({ reason: 'request-failed', status: 500, requestId: 'req-500' })
  expect(paths(broken.requests).at(-1)).toBe('POST /api/auth/sign-out')
})

it('stops when Retry-After is longer than 60 seconds', async () => {
  const transport = fakeTransport(async (request) => {
    if (request.path === '/api/auth/sign-in/email')
      return { status: 200, headers: {}, body: null }
    throw new HttpTransportError('retry-after-too-long', { status: 429, requestId: 'req-long' })
  })
  const parts = scripted([])
  const result = await runLegacyImport(argv, fakePorts({
    transport: transport.transport,
    terminal: parts.terminal,
  }))
  expect(result.report[0]).toEqual({
    class: 'stop',
    reason: 'retry-after-too-long',
    record: 'session',
    status: 429,
    requestId: 'req-long',
  })
  expect(transport.requests.map(request => request.path)).toContain('/api/auth/sign-out')
})

it('signs out when the run is interrupted during sign-in', async () => {
  let release!: (response: TransportResponse) => void
  let sent!: () => void
  const pending = new Promise<void>((resolve) => {
    sent = resolve
  })
  const transport = fakeTransport(async (request) => {
    if (request.path === '/api/auth/sign-in/email') {
      sent()
      return new Promise((resolve) => {
        release = resolve
      })
    }
    return { status: 200, headers: {}, body: null }
  })
  const parts = scripted([])
  const running = runLegacyImport(argv, fakePorts({
    transport: transport.transport,
    terminal: parts.terminal,
  }))
  await pending
  process.emit('SIGINT')
  release({ status: 200, headers: {}, body: null })
  await expect(running).rejects.toThrow('The run was interrupted.')
  expect(transport.requests.map(request => request.path)).toContain('/api/auth/sign-out')
})

it('signs out when the run is interrupted', async () => {
  let started!: () => void
  const pending = new Promise<void>((resolve) => {
    started = resolve
  })
  const transport = fakeTransport(async (request) => {
    if (request.path === '/api/session')
      return session('dispatcher')
    return { status: 200, headers: {}, body: null }
  })
  const parts = scripted([])
  parts.terminal.confirm = async (input) => {
    parts.seen.push(input)
    started()
    return new Promise(() => {})
  }
  const running = runLegacyImport(argv, fakePorts({
    transport: transport.transport,
    terminal: parts.terminal,
  }))
  await pending
  process.emit('SIGINT')
  await expect(running).rejects.toThrow('The run was interrupted.')
  expect(transport.requests.map(request => request.path)).toContain('/api/auth/sign-out')
  expect(JSON.stringify(parts.seen)).toContain(tenantName)
})

it('refuses to start without a tenant id and a server', async () => {
  await expect(runLegacyImport(['check'], fakePorts())).rejects.toBeInstanceOf(CheckConfigError)
  await expect(runLegacyImport(['check'], fakePorts())).rejects.toThrow('Check needs a tenant id and a server.')
})

/**
 * Locations the import would create. Names, addresses, and the zone are
 * invented. The report is not allowed to contain any of them.
 */
const heldId = '22222222-2222-4222-8222-222222222222'
const missingId = '44444444-4444-4444-8444-444444444444'
const archivedId = '55555555-5555-4555-8555-555555555555'
const liveId = '66666666-6666-4666-8666-666666666666'
const orphanId = '77777777-7777-4777-8777-777777777777'
const placeName = 'Harbour-House'
const placeAddress = 'Quay Lane 4'
const placeZone = 'zone-amber'
const adoptedName = 'Đakovo-Inn'
const adoptedAddress = 'Ulica  1'

function catalogueLocation(input: {
  readonly id: string
  readonly name: string
  readonly address: string | null
  readonly kind?: 'hotel' | 'address' | 'airport'
  readonly iata?: string | null
  readonly archivedAt?: string | null
  readonly email?: string
}) {
  return {
    id: input.id,
    name: input.name,
    kind: input.kind ?? 'hotel',
    address: input.address,
    iata: input.iata ?? null,
    place: null,
    archivedAt: input.archivedAt ?? null,
    embedUrl: null,
    ...(input.email === undefined ? {} : { email: input.email }),
  }
}

function plannedPart2(overrides: Partial<Part2> = {}): Part2 {
  return { ...emptyPart2(), ...overrides }
}

async function checkLocations(input: {
  readonly part2?: Part2
  readonly locations?: readonly ReturnType<typeof catalogueLocation>[]
  readonly partners?: readonly unknown[]
  readonly clients?: readonly unknown[]
  readonly listStatus?: number
  readonly listBody?: unknown
  readonly partnerStatus?: number
  readonly partnerBody?: unknown
  readonly clientStatus?: number
  readonly clientBody?: unknown
  readonly signOutStatus?: number
}) {
  const part2 = input.part2 ?? plannedPart2()
  const staged = fakeStagingStore({ part2 })
  const transport = fakeTransport(async (request) => {
    if (request.path === '/api/auth/sign-out')
      return { status: input.signOutStatus ?? 200, headers: { 'x-request-id': 'req-out' }, body: null }
    if (request.path === '/api/auth/sign-in/email')
      return { status: 200, headers: {}, body: null }
    if (request.path === '/api/session')
      return session('dispatcher')
    if (request.path.startsWith('/api/locations')) {
      return {
        status: input.listStatus ?? 200,
        headers: { 'x-request-id': 'req-locations' },
        body: input.listBody ?? { locations: input.locations ?? [] },
      }
    }
    if (request.path.startsWith('/api/partners')) {
      return {
        status: input.partnerStatus ?? 200,
        headers: { 'x-request-id': 'req-partners' },
        body: input.partnerBody ?? { partners: input.partners ?? [] },
      }
    }
    if (request.method === 'GET' && request.path.split('?')[0] === '/api/clients') {
      return {
        status: input.clientStatus ?? 200,
        headers: { 'x-request-id': 'req-clients' },
        body: input.clientBody ?? { clients: input.clients ?? [] },
      }
    }
    return { status: 500, headers: { 'x-request-id': 'req-unexpected' }, body: null }
  })
  const terminal = scripted([]).terminal
  const ports = fakePorts({
    transport: transport.transport,
    staging: staged.store,
    terminal,
  })
  const mode = await runCheck({ args: parseLegacyImportArgs(argv), ports })
  const result = finishMode(mode, undefined, ports)
  return { mode, result, requests: transport.requests, staged, part2 }
}

function officeWrites(requests: readonly TransportRequest[]): TransportRequest[] {
  return requests.filter(request => request.method !== 'GET' && !request.path.startsWith('/api/auth/'))
}

it('reads archived Locations, plans each create, and sends no write', async () => {
  const ran = await checkLocations({
    part2: plannedPart2({
      locationPlan: {
        airportIata: 'NTH',
        locations: [{
          name: placeName,
          kind: 'hotel',
          address: placeAddress,
          priceZone: placeZone,
        }],
      },
    }),
    locations: [
      foundAirport(),
      catalogueLocation({
        id: archivedId,
        name: 'Old Pier',
        address: null,
        archivedAt: '2026-03-04T05:06:07.000Z',
        email: sessionMail,
      }),
    ],
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([])
  expect(paths(ran.requests)).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'GET /api/locations?includeArchived=true',
    'GET /api/partners?includeArchived=true',
    'GET /api/clients',
    'POST /api/auth/sign-out',
  ])
  expect(officeWrites(ran.requests)).toEqual([])
  expect(ran.requests.every(request => request.expectedTenantId === undefined)).toBe(true)
  expect(ran.mode.plannedWrites).toEqual([{
    method: 'POST',
    path: '/api/locations',
    expectedTenantId: tenantId,
    body: { name: placeName, kind: 'hotel', address: placeAddress },
  }])
  expect(JSON.stringify(ran.mode.plannedWrites)).not.toContain(placeZone)
  expect(JSON.stringify(ran.result.report)).not.toContain(placeName)
  expect(JSON.stringify(ran.result.report)).not.toContain(placeAddress)
  expect(JSON.stringify(ran.result.report)).not.toContain(placeZone)
  expect(JSON.stringify(ran.result.report)).not.toContain('North Field')
  expect(JSON.stringify(ran.result.report)).not.toContain('Old Pier')
  expect(JSON.stringify(ran.result.report)).not.toContain(sessionMail)
  expect(JSON.stringify(ran.result)).not.toContain('NTH')
  expect(ran.staged.snapshot().part2).toBe(ran.part2)
})

it('adopts an unmapped Location with the same normalised name and address', async () => {
  const ran = await checkLocations({
    part2: plannedPart2({
      locationPlan: {
        airportIata: airportCode,
        locations: [
          { name: adoptedName, kind: 'hotel', address: adoptedAddress, priceZone: placeZone },
          { name: placeName, kind: 'address', address: placeAddress, priceZone: placeZone },
        ],
      },
    }),
    locations: [
      foundAirport(),
      catalogueLocation({
        id: archivedId,
        name: 'dakovo inn',
        address: 'ulica 1',
        kind: 'address',
        archivedAt: '2026-03-04T05:06:07.000Z',
      }),
      catalogueLocation({
        id: liveId,
        name: 'dakovo inn',
        address: 'ulica 1',
        kind: 'hotel',
      }),
    ],
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([{
    class: 'report',
    reason: 'record-adopted',
    record: 'location',
    transferproId: liveId,
  }])
  expect(ran.mode.plannedWrites).toEqual([{
    method: 'POST',
    path: '/api/locations',
    expectedTenantId: tenantId,
    body: { name: placeName, kind: 'address', address: placeAddress },
  }])
  expect(officeWrites(ran.requests)).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain('akovo')
  expect(JSON.stringify(ran.result.report)).not.toContain('lica')
  expect(JSON.stringify(ran.result.report)).not.toContain(placeZone)
})

it('drops the creates when sign-out fails', async () => {
  const ran = await checkLocations({
    signOutStatus: 500,
    part2: plannedPart2({
      locationPlan: {
        airportIata: airportCode,
        locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
      },
    }),
    locations: [foundAirport()],
  })
  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'session',
    status: 500,
    requestId: 'req-out',
  }])
  expect(ran.mode.plannedWrites).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(placeName)
})

it('adopts an archived Location when it is the only identical one', async () => {
  const ran = await checkLocations({
    part2: plannedPart2({
      locationPlan: {
        airportIata: airportCode,
        locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
      },
    }),
    locations: [
      foundAirport(),
      catalogueLocation({
        id: archivedId,
        name: 'harbour house',
        address: 'quay lane 4',
        archivedAt: '2026-03-04T05:06:07.000Z',
      }),
    ],
  })
  expect(ran.result).toMatchObject({
    exitCode: 0,
    report: [{ class: 'report', reason: 'record-adopted', record: 'location', transferproId: archivedId }],
  })
  expect(ran.mode.plannedWrites).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(placeName)
})

it('stops when the Locations list cannot be read', async () => {
  const ran = await checkLocations({ listStatus: 503, listBody: { message: placeName } })
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'location',
    status: 503,
    requestId: 'req-locations',
  }])
  expect(paths(ran.requests).at(-1)).toBe('POST /api/auth/sign-out')
  expect(JSON.stringify(ran.result.report)).not.toContain(placeName)
  expect(officeWrites(ran.requests)).toEqual([])
})

it('stops when the same name has other details, and does not adopt', async () => {
  const ran = await checkLocations({
    part2: plannedPart2({
      locationPlan: {
        airportIata: airportCode,
        locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
      },
    }),
    locations: [
      foundAirport(),
      catalogueLocation({ id: liveId, name: placeName, address: placeAddress }),
      catalogueLocation({ id: heldId, name: placeName, address: 'Other Lane 9', archivedAt: '2026-03-04T05:06:07.000Z' }),
    ],
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'name-conflict',
    record: 'location',
    transferproId: heldId,
  }])
  expect(ran.mode.plannedWrites).toEqual([])
  expect(officeWrites(ran.requests)).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(placeName)
  expect(JSON.stringify(ran.result.report)).not.toContain(placeAddress)
  expect(JSON.stringify(ran.result.report)).not.toContain('Other Lane 9')
})

it('skips a mapped Location the Tenant holds, archived ones included', async () => {
  const ran = await checkLocations({
    part2: plannedPart2({
      target: { tenantId, server },
      map: [{ record: 'location', transferproId: archivedId, sourceKey: 'harbour house\nquay lane 4' }],
      locationPlan: {
        airportIata: airportCode,
        locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
      },
    }),
    locations: [
      foundAirport(),
      catalogueLocation({
        id: archivedId,
        name: 'Some Other Spelling',
        address: 'Somewhere 2',
        archivedAt: '2026-03-04T05:06:07.000Z',
      }),
    ],
  })

  expect(ran.result).toMatchObject({ exitCode: 0, report: [] })
  expect(ran.mode.plannedWrites).toEqual([])
  expect(officeWrites(ran.requests)).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(placeName)
  expect(JSON.stringify(ran.result.report)).not.toContain('Somewhere')
})

it('stops when a later map row for the same place is missing', async () => {
  const ran = await checkLocations({
    part2: plannedPart2({
      target: { tenantId, server },
      map: [
        { record: 'location', transferproId: heldId, sourceKey: 'harbour house\nquay lane 4' },
        { record: 'location', transferproId: missingId, sourceKey: 'harbour house\nquay lane 4' },
      ],
      locationPlan: {
        airportIata: airportCode,
        locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
      },
    }),
    locations: [foundAirport(), catalogueLocation({ id: heldId, name: 'Kept', address: null })],
  })
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'mapped-record-missing',
    record: 'location',
    transferproId: missingId,
  }])
  expect(ran.mode.plannedWrites).toEqual([])
  expect(officeWrites(ran.requests)).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(placeName)
})

it('stops when a mapped Location is gone, including one the plan no longer names', async () => {
  const ran = await checkLocations({
    part2: plannedPart2({
      target: { tenantId, server },
      map: [
        { record: 'location', transferproId: missingId, sourceKey: 'harbour house\nquay lane 4' },
        { record: 'location', transferproId: orphanId, sourceKey: 'old pier\ncoast road' },
        { record: 'location', transferproId: missingId, sourceKey: 'again\nroad' },
        { record: 'location', transferproId: 'not-a-uuid', sourceKey: 'bad id\nroad' },
        { record: 'client', transferproId: heldId, sourceKey: 'not-a-location' },
      ],
      locationPlan: {
        airportIata: airportCode,
        locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
      },
    }),
    locations: [foundAirport()],
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([
    { class: 'stop', reason: 'mapped-record-missing', record: 'location', transferproId: missingId },
    { class: 'stop', reason: 'mapped-record-missing', record: 'location', transferproId: orphanId },
    { class: 'stop', reason: 'mapped-record-missing', record: 'location' },
    { class: 'stop', reason: 'mapped-record-missing', record: 'client', transferproId: heldId },
  ])
  expect(ran.mode.plannedWrites).toEqual([])
  expect(officeWrites(ran.requests)).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(placeName)
  expect(JSON.stringify(ran.result.report)).not.toContain('old pier')
  expect(JSON.stringify(ran.result.report)).not.toContain('not-a-location')
  expect(JSON.stringify(ran.result.report)).not.toContain('not-a-uuid')
})

it('stops when a non-empty map names another Tenant or server, and does not read Locations', async () => {
  const otherServer = await checkLocations({
    part2: plannedPart2({
      target: { tenantId, server: 'https://other.example.test' },
      map: [{ record: 'location', transferproId: heldId, sourceKey: 'harbour house\nquay lane 4' }],
      locationPlan: {
        airportIata: 'NTH',
        locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
      },
    }),
  })
  expect(otherServer.result.report).toEqual([{
    class: 'stop',
    reason: 'staging-other-target',
    record: 'tenant',
  }])
  expect(paths(otherServer.requests)).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'POST /api/auth/sign-out',
  ])
  expect(JSON.stringify(otherServer.result.report)).not.toContain('other.example.test')
  expect(JSON.stringify(otherServer.result.report)).not.toContain(placeName)

  const otherTenant = await checkLocations({
    part2: plannedPart2({
      target: { tenantId: otherId, server },
      map: [{ record: 'partner', transferproId: heldId, sourceKey: 'partner-key' }],
    }),
  })
  expect(otherTenant.result.report).toEqual([{
    class: 'stop',
    reason: 'staging-other-target',
    record: 'tenant',
  }])
  expect(paths(otherTenant.requests)).not.toContain('GET /api/locations?includeArchived=true')

  const unnamed = await checkLocations({
    part2: plannedPart2({
      target: null,
      map: [{ record: 'location', transferproId: heldId, sourceKey: 'harbour house\nquay lane 4' }],
      locationPlan: { airportIata: airportCode, locations: [] },
    }),
    locations: [foundAirport(), catalogueLocation({ id: heldId, name: 'Kept', address: null })],
  })
  expect(unnamed.result).toMatchObject({ exitCode: 0, report: [] })
  expect(paths(unnamed.requests)).toContain('GET /api/locations?includeArchived=true')

  const emptyMap = await checkLocations({
    part2: plannedPart2({
      target: { tenantId: otherId, server: 'https://other.example.test' },
      map: [],
      locationPlan: { airportIata: airportCode, locations: [] },
    }),
    locations: [foundAirport()],
  })
  expect(emptyMap.result).toMatchObject({ exitCode: 0, report: [] })
  expect(paths(emptyMap.requests)).toContain('GET /api/locations?includeArchived=true')
})

it('stops when the airport is missing and does not create one', async () => {
  const missing = await checkLocations({
    part2: plannedPart2({
      locationPlan: {
        airportIata: 'NTH',
        locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
      },
    }),
    locations: [
      catalogueLocation({ id: heldId, name: 'North Field', address: null, kind: 'hotel', iata: null }),
    ],
  })
  expect(missing.result.exitCode).toBe(1)
  expect(missing.result.report).toEqual([{
    class: 'stop',
    reason: 'airport-not-found',
    record: 'location',
  }])
  expect(missing.mode.plannedWrites).toEqual([])
  expect(officeWrites(missing.requests)).toEqual([])
  expect(JSON.stringify(missing.result.report)).not.toContain('NTH')
  expect(JSON.stringify(missing.result.report)).not.toContain('North Field')
  expect(JSON.stringify(missing.result.report)).not.toContain(placeName)
})

it('stops when the airport code is empty or missing', async () => {
  // List mode stores a missing code as null. A blank code is the same stop.
  for (const airportIata of [null, '', '   ']) {
    const ran = await checkLocations({
      part2: plannedPart2({
        locationPlan: {
          airportIata,
          locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
        },
      }),
      locations: [foundAirport()],
    })
    expect(ran.result.exitCode).toBe(1)
    expect(ran.result.report).toEqual([{
      class: 'stop',
      reason: 'airport-not-found',
      record: 'location',
    }])
    expect(ran.mode.plannedWrites).toEqual([])
    expect(officeWrites(ran.requests)).toEqual([])
    expect(reportScreen(ran.result.report)).toBe('The airport is not in the Tenant.\n')
    expect(JSON.stringify(ran.result)).not.toContain(airportCode)
    expect(JSON.stringify(ran.result)).not.toContain('North Field')
    expect(JSON.stringify(ran.result)).not.toContain(placeName)
    expect(JSON.stringify(ran.result)).not.toContain(placeAddress)
    expect(JSON.stringify(ran.result)).not.toContain(placeZone)
  }
})

it('stops when the airport is archived, and still finds a live one with the same code', async () => {
  const plan = {
    airportIata: airportCode,
    locations: [{ name: placeName, kind: 'hotel' as const, address: placeAddress, priceZone: placeZone }],
  }
  const archived = catalogueLocation({
    id: archivedId,
    name: 'North Field',
    address: null,
    kind: 'airport',
    iata: airportCode,
    archivedAt: '2026-03-04T05:06:07.000Z',
  })
  const archivedOnly = await checkLocations({
    part2: plannedPart2({ locationPlan: plan }),
    locations: [archived],
  })
  expect(archivedOnly.result.exitCode).toBe(1)
  expect(archivedOnly.result.report).toEqual([{
    class: 'stop',
    reason: 'airport-archived',
    record: 'location',
  }])
  expect(archivedOnly.mode.plannedWrites).toEqual([])
  expect(officeWrites(archivedOnly.requests)).toEqual([])
  expect(reportScreen(archivedOnly.result.report)).toBe('The airport is archived.\n')
  expect(JSON.stringify(archivedOnly.result)).not.toContain(airportCode)
  expect(JSON.stringify(archivedOnly.result)).not.toContain('North Field')
  expect(JSON.stringify(archivedOnly.result)).not.toContain(placeName)
  expect(JSON.stringify(archivedOnly.result)).not.toContain(placeAddress)
  expect(JSON.stringify(archivedOnly.result)).not.toContain(placeZone)

  const live = await checkLocations({
    part2: plannedPart2({ locationPlan: plan }),
    locations: [
      archived,
      catalogueLocation({
        id: liveId,
        name: 'North Field',
        address: null,
        kind: 'airport',
        iata: airportCode,
      }),
    ],
  })
  expect(live.result.exitCode).toBe(0)
  expect(live.result.report).toEqual([])
  expect(live.mode.plannedWrites).toEqual([{
    method: 'POST',
    path: '/api/locations',
    expectedTenantId: tenantId,
    body: { name: placeName, kind: 'hotel', address: placeAddress },
  }])
  expect(officeWrites(live.requests)).toEqual([])
  expect(JSON.stringify(live.result)).not.toContain(airportCode)
  expect(JSON.stringify(live.result)).not.toContain('North Field')
  expect(JSON.stringify(live.result)).not.toContain(placeName)
})

it('stops on a route limit, and does not cut or skip the record', async () => {
  const longName = `Quay-${'x'.repeat(LOCATION_NAME_MAX_LENGTH)}`
  const longAddress = `Lane-${'y'.repeat(LOCATION_ADDRESS_MAX_LENGTH)}`
  // The hyphen becomes a space under the same normalisation as the map key.
  const longKey = `quay ${'x'.repeat(LOCATION_NAME_MAX_LENGTH)}\n`
  const ran = await checkLocations({
    part2: plannedPart2({
      target: { tenantId, server },
      map: [{ record: 'location', transferproId: heldId, sourceKey: longKey }],
      locationPlan: {
        airportIata: airportCode,
        locations: [
          { name: longName, kind: 'hotel', address: null, priceZone: placeZone },
          { name: 'Pier', kind: 'address', address: longAddress, priceZone: placeZone },
          { name: '   ', kind: 'hotel', address: null, priceZone: placeZone },
        ],
      },
    }),
    locations: [
      foundAirport(),
      catalogueLocation({ id: heldId, name: 'Kept', address: null }),
    ],
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([
    { class: 'stop', reason: 'route-limit', record: 'location', field: 'name', fault: 'too-long' },
    { class: 'stop', reason: 'route-limit', record: 'location', field: 'address', fault: 'too-long' },
    { class: 'stop', reason: 'route-limit', record: 'location', field: 'name', fault: 'missing' },
  ])
  expect(ran.mode.plannedWrites).toEqual([])
  expect(officeWrites(ran.requests)).toEqual([])
  expect(JSON.stringify(ran.requests)).not.toContain('Quay-')
  expect(JSON.stringify(ran.requests)).not.toContain('Lane-')
  expect(JSON.stringify(ran.result.report)).not.toContain('Quay-')
  expect(JSON.stringify(ran.result.report)).not.toContain('Lane-')
  expect(JSON.stringify(ran.result.report)).not.toContain(placeZone)
})

it('keeps a bad Locations list out of the report', async () => {
  const ran = await checkLocations({
    listBody: { locations: [{ name: placeName, email: sessionMail }] },
  })
  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'location',
    status: 200,
    requestId: 'req-locations',
  }])
  expect(JSON.stringify(ran.result.report)).not.toContain(placeName)
  expect(JSON.stringify(ran.result.report)).not.toContain(sessionMail)
  expect(officeWrites(ran.requests)).toEqual([])
})

const partnerId = '77777777-7777-4777-8777-777777777777'
const clientId = '66666666-6666-4666-8666-666666666666'
const otherClientId = '55555555-5555-4555-8555-555555555555'
const deskName = 'Cedar Desk'
const agencyName = 'Cedar Agency'
const deskPhone = '+385 21 555'
const deskEmail = 'ops@cedar.test'
const agencyOib = '12345678903'
const agencyNote = 'Rok plaćanja: 14'
const clerkName = 'Nia Clerk'

function cataloguePartner(input: {
  readonly id: string
  readonly name: string
  readonly archivedAt?: string | null
  readonly phone?: string | null
}) {
  return {
    id: input.id,
    name: input.name,
    phone: input.phone ?? null,
    email: null,
    note: null,
    archivedAt: input.archivedAt ?? null,
  }
}

function catalogueClient(input: {
  readonly id: string
  readonly name: string
  readonly kind: 'agency' | 'hotel' | 'individual'
}) {
  return {
    id: input.id,
    name: input.name,
    kind: input.kind,
    version: 1,
    changedAt: '2026-03-04T05:06:07.000Z',
    changedByName: clerkName,
  }
}

const agencyBilling = {
  legalName: agencyName,
  country: 'HR' as const,
  oib: agencyOib,
  vatId: null,
  address: '1 Lane, 10000, South Town',
  guestNameOnInvoice: false as const,
}

function partyPart2(input: {
  readonly partners?: Part2['clientPartnerPlan']['partners']
  readonly clients?: Part2['clientPartnerPlan']['clients']
  readonly locations?: Part2['locationPlan']['locations']
}): Part2 {
  return plannedPart2({
    locationPlan: { airportIata: airportCode, locations: input.locations ?? [] },
    clientPartnerPlan: { clients: input.clients ?? [], partners: input.partners ?? [] },
  })
}

const deskPartner = {
  rowId: 1,
  name: deskName,
  phone: deskPhone,
  email: deskEmail,
  note: agencyNote,
}

const agencyClient = {
  rowId: 2,
  name: agencyName,
  kind: 'agency' as const,
  billing: agencyBilling,
  note: agencyNote,
}

it('reads archived Partners and Clients, and plans Partners before Clients', async () => {
  const ran = await checkLocations({
    part2: partyPart2({
      locations: [{ name: placeName, kind: 'hotel', address: placeAddress, priceZone: placeZone }],
      partners: [deskPartner],
      clients: [agencyClient],
    }),
    locations: [foundAirport()],
    partners: [cataloguePartner({
      id: partnerId,
      name: 'Old Desk',
      archivedAt: '2026-03-04T05:06:07.000Z',
      phone: deskPhone,
    })],
    clients: [catalogueClient({ id: clientId, name: 'Other Agency', kind: 'hotel' })],
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([])
  expect(paths(ran.requests)).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'GET /api/locations?includeArchived=true',
    'GET /api/partners?includeArchived=true',
    'GET /api/clients',
    'POST /api/auth/sign-out',
  ])
  expect(officeWrites(ran.requests)).toEqual([])
  expect(ran.mode.plannedWrites).toEqual([
    {
      method: 'POST',
      path: '/api/locations',
      expectedTenantId: tenantId,
      body: { name: placeName, kind: 'hotel', address: placeAddress },
    },
    {
      method: 'POST',
      path: '/api/partners',
      expectedTenantId: tenantId,
      body: { name: deskName, phone: deskPhone, email: deskEmail, note: agencyNote },
    },
    {
      method: 'POST',
      path: '/api/clients',
      expectedTenantId: tenantId,
      body: { name: agencyName, kind: 'agency' },
    },
  ])
  expect(JSON.stringify(ran.result.report)).not.toContain(deskName)
  expect(JSON.stringify(ran.result.report)).not.toContain(deskPhone)
  expect(JSON.stringify(ran.result.report)).not.toContain(deskEmail)
  expect(JSON.stringify(ran.result.report)).not.toContain(agencyOib)
  expect(JSON.stringify(ran.result.report)).not.toContain(agencyNote)
  expect(JSON.stringify(ran.result.report)).not.toContain(clerkName)
})

it('adopts a Client of the same name and kind, and a Partner of the same name', async () => {
  const ran = await checkLocations({
    part2: partyPart2({ partners: [deskPartner], clients: [agencyClient] }),
    locations: [foundAirport()],
    partners: [cataloguePartner({
      id: partnerId,
      name: 'CEDAR DESK',
      archivedAt: '2026-03-04T05:06:07.000Z',
      phone: null,
    })],
    clients: [catalogueClient({ id: clientId, name: 'cedar agency', kind: 'agency' })],
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([
    { class: 'report', reason: 'record-adopted', record: 'partner', transferproId: partnerId },
    { class: 'report', reason: 'record-adopted', record: 'client', transferproId: clientId },
  ])
  expect(ran.mode.plannedWrites).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(deskName)
  expect(JSON.stringify(ran.result.report)).not.toContain(agencyName)
  expect(JSON.stringify(ran.result.report)).not.toContain(deskPhone)
})

it('stops when a Client has the same name and another kind', async () => {
  const ran = await checkLocations({
    part2: partyPart2({ clients: [agencyClient] }),
    locations: [foundAirport()],
    clients: [catalogueClient({ id: otherClientId, name: agencyName, kind: 'individual' })],
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'name-conflict',
    record: 'client',
    transferproId: otherClientId,
  }])
  expect(ran.mode.plannedWrites).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(agencyName)
})

it('reports a Client with no billing details and still plans the create', async () => {
  const ran = await checkLocations({
    part2: partyPart2({
      clients: [{ rowId: 4, name: 'Walk In', kind: 'individual', billing: null, note: null }],
    }),
    locations: [foundAirport()],
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([{
    class: 'report',
    reason: 'client-without-billing',
    record: 'client',
    rowId: 4,
  }])
  expect(ran.mode.plannedWrites).toEqual([{
    method: 'POST',
    path: '/api/clients',
    expectedTenantId: tenantId,
    body: { name: 'Walk In', kind: 'individual' },
  }])
  expect(JSON.stringify(ran.result.report)).not.toContain('Walk In')
})

it('stops when the Partner list or the Client list cannot be read', async () => {
  const partnersDown = await checkLocations({
    part2: partyPart2({}),
    locations: [foundAirport()],
    partnerStatus: 503,
    partnerBody: { message: deskName },
  })
  expect(partnersDown.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'partner',
    status: 503,
    requestId: 'req-partners',
  }])
  expect(JSON.stringify(partnersDown.result.report)).not.toContain(deskName)
  expect(officeWrites(partnersDown.requests)).toEqual([])

  const clientsDown = await checkLocations({
    part2: partyPart2({}),
    locations: [foundAirport()],
    clientStatus: 502,
    clientBody: { message: agencyName, email: deskEmail },
  })
  expect(clientsDown.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'client',
    status: 502,
    requestId: 'req-clients',
  }])
  expect(JSON.stringify(clientsDown.result.report)).not.toContain(agencyName)
  expect(JSON.stringify(clientsDown.result.report)).not.toContain(deskEmail)
})

it('stops when a mapped Client is not in the Tenant', async () => {
  const ran = await checkLocations({
    part2: plannedPart2({
      target: { tenantId, server },
      map: [{ record: 'client', transferproId: clientId, sourceKey: 'cedar agency\nagency' }],
      locationPlan: { airportIata: airportCode, locations: [] },
      clientPartnerPlan: { clients: [agencyClient], partners: [] },
    }),
    locations: [foundAirport()],
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'mapped-record-missing',
    record: 'client',
    transferproId: clientId,
  }])
  expect(ran.mode.plannedWrites).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(agencyName)
})

it('names the field and the kind of fault when a Client or Partner breaks a route limit', async () => {
  const longPhone = '1'.repeat(41)
  const longLegalName = 'A'.repeat(201)
  const badEmail = 'not-an-email'
  const ran = await checkLocations({
    part2: partyPart2({
      partners: [{ rowId: 1, name: deskName, phone: longPhone, email: badEmail, note: null }],
      clients: [{
        rowId: 2,
        name: agencyName,
        kind: 'agency',
        billing: { ...agencyBilling, legalName: longLegalName },
        note: 'n'.repeat(2001),
      }],
    }),
    locations: [foundAirport()],
  })

  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([
    { class: 'stop', reason: 'route-limit', record: 'partner', rowId: 1, field: 'phone', fault: 'too-long' },
    { class: 'stop', reason: 'route-limit', record: 'partner', rowId: 1, field: 'email', fault: 'invalid' },
    { class: 'stop', reason: 'route-limit', record: 'client', rowId: 2, field: 'note', fault: 'too-long' },
    { class: 'stop', reason: 'route-limit', record: 'client', rowId: 2, field: 'legalName', fault: 'too-long' },
  ])
  expect(ran.mode.plannedWrites).toEqual([])
  expect(JSON.stringify(ran.result.report)).not.toContain(longPhone)
  expect(JSON.stringify(ran.result.report)).not.toContain(longLegalName)
  expect(JSON.stringify(ran.result.report)).not.toContain(badEmail)
})
