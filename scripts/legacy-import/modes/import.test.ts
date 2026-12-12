import type { Part2, TransportRequest, TransportResponse } from '../ports'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { emptyPart2, fakePorts, fakeStagingStore } from '../fakes'
import { HttpTransportError } from '../http-transport'
import { runLegacyImport } from '../run'
import { createTerminal, REPORT_FILE_NAME } from '../terminal'

/**
 * Seam: one import-mode run through the ports. Names, addresses, the zone,
 * and the mail below are invented. The report is not allowed to contain them.
 */

const tenantId = '11111111-1111-4111-8111-111111111111'
const server = 'https://import.example.test'
const email = 'operator@example.test'
const password = 'from-the-prompt'
const tenantName = 'North Yard'
const sessionMail = 'session-mail@example.test'
const phone = '+1-555-0100'
const oib = '12345678901'
const note = 'invented-note-620'

const airportId = '88888888-8888-4888-8888-888888888888'
const createdId = '99999999-9999-4999-8999-999999999999'
const secondId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const adoptedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const twinId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const conflictId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

const placeName = 'Cedar Annex'
const placeAddress = '2 Mill Road'
const placeZone = 'zone-cedar'
const secondName = 'Birch Shed'
const secondAddress = '9 Hill'
const secondZone = 'zone-birch'
const airportCode = 'NTH'

const argv = ['import', '--tenant', tenantId, '--server', server]

function session(): TransportResponse {
  return {
    status: 200,
    headers: { 'x-request-id': 'req-session' },
    body: { tenantId, tenantName, role: 'dispatcher', email: sessionMail },
  }
}

function location(input: {
  readonly id: string
  readonly name: string
  readonly address: string | null
  readonly kind?: 'hotel' | 'address' | 'airport'
  readonly iata?: string | null
}) {
  return {
    id: input.id,
    name: input.name,
    kind: input.kind ?? 'hotel',
    address: input.address,
    iata: input.iata ?? null,
    place: null,
    archivedAt: null,
    embedUrl: null,
    phone,
    oib,
    note,
  }
}

function airport() {
  return location({ id: airportId, name: 'North Field', address: null, kind: 'airport', iata: airportCode })
}

function plan(locations: Part2['locationPlan']['locations']): Part2 {
  return {
    ...emptyPart2(),
    locationPlan: { airportIata: airportCode, locations },
  }
}

const cedar = { name: placeName, kind: 'hotel' as const, address: placeAddress, priceZone: placeZone }
const birch = { name: secondName, kind: 'address' as const, address: secondAddress, priceZone: secondZone }

function scripted(options: {
  readonly part2?: Part2
  readonly failSecondCreate?: boolean
  readonly loseFirstAnswer?: boolean
  readonly retryAfterMiss?: boolean
  readonly throwOnCreate?: boolean
  readonly failRecord?: boolean
  readonly lists: readonly unknown[][]
}) {
  let posts = 0
  let locationGets = 0
  const requests: TransportRequest[] = []
  const mapLengths: number[] = []
  const staged = fakeStagingStore({ part2: options.part2 ?? plan([cedar]) })
  const store = staged.store
  const writePart2 = store.writePart2.bind(store)
  store.writePart2 = async (part2) => {
    mapLengths.push(part2.map.length)
    if (options.failRecord === true)
      throw new Error(`record failed ${placeName}`)
    await writePart2(part2)
  }
  return {
    requests,
    mapLengths,
    staged,
    posts: () => posts,
    locationGets: () => locationGets,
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
          const body = options.lists[locationGets] ?? options.lists.at(-1) ?? []
          locationGets += 1
          return { status: 200, headers: { 'x-request-id': 'req-locations' }, body: { locations: body } }
        }
        if (request.method === 'GET' && request.path.startsWith('/api/partners'))
          return { status: 200, headers: { 'x-request-id': 'req-partners' }, body: { partners: [] } }
        if (request.method === 'GET' && request.path.split('?')[0] === '/api/clients')
          return { status: 200, headers: { 'x-request-id': 'req-clients' }, body: { clients: [] } }
        if (request.method === 'POST' && request.path === '/api/locations') {
          posts += 1
          if (options.throwOnCreate === true && posts === 1)
            throw new Error(`create failed ${placeName}`)
          if (options.loseFirstAnswer === true && posts === 1)
            throw new HttpTransportError('network')
          if (options.retryAfterMiss === true && posts === 1)
            throw new HttpTransportError('network')
          if (options.failSecondCreate === true && posts === 2) {
            return { status: 400, headers: { 'x-request-id': 'req-stop' }, body: { message: placeName, email: sessionMail } }
          }
          const sent = request.body as { readonly name?: string, readonly address?: string | null }
          const id = sent.name === secondName ? secondId : createdId
          return {
            status: 200,
            headers: { 'x-request-id': 'req-create' },
            body: location({ id, name: sent.name ?? placeName, address: sent.address ?? null }),
          }
        }
        return { status: 500, headers: { 'x-request-id': 'req-unexpected' }, body: { message: placeName } }
      },
    },
  }
}

async function runImport(options: {
  readonly part2?: Part2
  readonly lists: readonly unknown[][]
  readonly failSecondCreate?: boolean
  readonly loseFirstAnswer?: boolean
  readonly retryAfterMiss?: boolean
  readonly throwOnCreate?: boolean
  readonly failRecord?: boolean
  readonly recordDirectory?: string
  readonly terminal?: ReturnType<typeof createTerminal>
}) {
  const script = scripted(options)
  const prompts: string[] = []
  const terminal = options.terminal ?? {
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
    async confirm() {
      prompts.push('confirm')
      return true
    },
    printReport() {},
  }
  const result = await runLegacyImport(options.recordDirectory === undefined ? argv : [...argv, '--record', options.recordDirectory], fakePorts({
    transport: script.transport,
    staging: script.staged.store,
    terminal,
  }))
  return { result, ...script, prompts }
}

function creates(requests: readonly TransportRequest[]): TransportRequest[] {
  return requests.filter(request => request.method === 'POST' && request.path === '/api/locations')
}

function quiet(report: unknown): void {
  const text = JSON.stringify(report)
  expect(text).not.toContain(placeName)
  expect(text).not.toContain(placeAddress)
  expect(text).not.toContain(secondName)
  expect(text).not.toContain(secondAddress)
  expect(text).not.toContain(placeZone)
  expect(text).not.toContain(secondZone)
  expect(text).not.toContain(sessionMail)
  expect(text).not.toContain(email)
  expect(text).not.toContain(password)
  expect(text).not.toContain(phone)
  expect(text).not.toContain(oib)
  expect(text).not.toContain(note)
  expect(text).not.toContain(tenantName)
  expect(text).not.toContain(airportCode)
  expect(text).not.toContain('North Field')
}

it('creates each Location, records the id before the next, and signs out', async () => {
  const created = location({ id: createdId, name: placeName, address: placeAddress })
  const second = location({ id: secondId, name: secondName, address: secondAddress })
  const ran = await runImport({
    part2: plan([cedar, birch]),
    lists: [[airport()], [airport(), created, second]],
  })

  expect(ran.result.exitCode).toBe(0)
  expect(ran.result.report).toEqual([])
  expect(ran.prompts).toEqual(['email', 'password', 'confirm'])
  expect(creates(ran.requests).map(request => ({
    method: request.method,
    path: request.path,
    expectedTenantId: request.expectedTenantId,
    body: request.body,
    aborted: request.signal?.aborted ?? null,
  }))).toEqual([
    {
      method: 'POST',
      path: '/api/locations',
      expectedTenantId: tenantId,
      body: { name: placeName, kind: 'hotel', address: placeAddress },
      aborted: false,
    },
    {
      method: 'POST',
      path: '/api/locations',
      expectedTenantId: tenantId,
      body: { name: secondName, kind: 'address', address: secondAddress },
      aborted: false,
    },
  ])
  expect(ran.requests.at(-1)?.path).toBe('/api/auth/sign-out')
  expect(ran.requests.some(request => request.method === 'GET' && request.expectedTenantId !== undefined)).toBe(false)
  expect(ran.mapLengths).toEqual([1, 2])
  const saved = ran.staged.snapshot()
  expect(saved.part2.target).toEqual({ tenantId, server })
  expect(saved.part2.map).toEqual([
    { record: 'location', transferproId: createdId, sourceKey: 'cedar annex\n2 mill road' },
    { record: 'location', transferproId: secondId, sourceKey: 'birch shed\n9 hill' },
  ])
  const importedOn = new Date().toISOString().slice(0, 10)
  expect(saved.part1).toEqual([
    { transferproId: createdId, record: 'location', priceZone: placeZone, importedOn },
    { transferproId: secondId, record: 'location', priceZone: secondZone, importedOn },
  ])
  quiet(ran.result.report)
})

it('writes the report to the screen and to a file beside part 1, with no value from the plan', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-620-'))
  const screen: string[] = []
  const terminal = createTerminal({
    async readLine(prompt) {
      if (prompt.startsWith('Email'))
        return email
      return 'yes'
    },
    async readSecret() {
      return password
    },
    write(text) {
      screen.push(text)
    },
  })
  try {
    const created = location({ id: createdId, name: placeName, address: placeAddress })
    const twin = location({ id: twinId, name: 'cedar annex', address: 'Other Road 1' })
    const ran = await runImport({
      lists: [[airport()], [airport(), created, twin]],
      recordDirectory: directory,
      terminal,
    })
    expect(ran.result.exitCode).toBe(0)
    expect(ran.result.report).toEqual([{
      class: 'report',
      reason: 'same-name-after-import',
      record: 'location',
      transferproId: twinId,
    }])
    const file = readFileSync(join(directory, REPORT_FILE_NAME), 'utf8')
    expect(file).toBe(`${JSON.stringify(ran.result.report, null, 2)}\n`)
    const shown = screen.join('')
    expect(shown).toContain('A record with the same name was not created or adopted by this run.')
    quiet(file)
    expect(shown).not.toContain(placeName)
    expect(shown).not.toContain(placeAddress)
    expect(shown).not.toContain(sessionMail)
    expect(shown).not.toContain(password)
    expect(shown).not.toContain(phone)
    expect(shown).not.toContain(oib)
    expect(shown).not.toContain(note)
    expect(file).not.toContain(directory)
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('does not write when the check has a stop', async () => {
  const ran = await runImport({
    lists: [[airport(), location({ id: conflictId, name: placeName, address: 'Other Road 1' })]],
  })
  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'name-conflict',
    record: 'location',
    transferproId: conflictId,
  }])
  expect(creates(ran.requests)).toEqual([])
  expect(ran.locationGets()).toBe(1)
  expect(ran.staged.snapshot().part2.map).toEqual([])
  expect(ran.requests.at(-1)?.path).toBe('/api/auth/sign-out')
  quiet(ran.result.report)
})

it('adopts an identical Location and does not create it', async () => {
  const ran = await runImport({
    lists: [[airport(), location({ id: adoptedId, name: 'cedar annex', address: '2 mill road' })]],
  })
  expect(ran.result.exitCode).toBe(0)
  expect(creates(ran.requests)).toEqual([])
  expect(ran.result.report).toEqual([{
    class: 'report',
    reason: 'record-adopted',
    record: 'location',
    transferproId: adoptedId,
  }])
  expect(ran.staged.snapshot().part2.map).toEqual([
    { record: 'location', transferproId: adoptedId, sourceKey: 'cedar annex\n2 mill road' },
  ])
  expect(ran.staged.snapshot().part1.map(record => record.transferproId)).toEqual([adoptedId])
  quiet(ran.result.report)
})

it('stops on any error other than a lost answer, and skips the closing look', async () => {
  const ran = await runImport({
    part2: plan([cedar, birch]),
    lists: [[airport()]],
    failSecondCreate: true,
  })
  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'location',
    status: 400,
    requestId: 'req-stop',
  }])
  expect(ran.posts()).toBe(2)
  expect(ran.locationGets()).toBe(1)
  expect(ran.staged.snapshot().part2.map.map(entry => entry.transferproId)).toEqual([createdId])
  expect(ran.requests.at(-1)?.path).toBe('/api/auth/sign-out')
  quiet(ran.result.report)
})

it('checks whether the record exists when the answer to a create is lost, and does not create it again', async () => {
  const created = location({ id: createdId, name: placeName, address: placeAddress })
  const ran = await runImport({
    lists: [[airport()], [airport(), created]],
    loseFirstAnswer: true,
  })
  expect(ran.result.exitCode).toBe(0)
  expect(ran.posts()).toBe(1)
  expect(ran.staged.snapshot().part2.map).toEqual([
    { record: 'location', transferproId: createdId, sourceKey: 'cedar annex\n2 mill road' },
  ])
  expect(ran.result.report).toEqual([])
  quiet(ran.result.report)
})

it('sends the create once more when the lost answer did not leave a record', async () => {
  const created = location({ id: createdId, name: placeName, address: placeAddress })
  const ran = await runImport({
    lists: [[airport()], [airport()], [airport(), created]],
    retryAfterMiss: true,
  })
  expect(ran.result.exitCode).toBe(0)
  expect(ran.posts()).toBe(2)
  expect(creates(ran.requests)).toHaveLength(2)
  expect(ran.staged.snapshot().part2.map.map(entry => entry.transferproId)).toEqual([createdId])
})

it('turns a thrown create error into a stop report and still signs out', async () => {
  const ran = await runImport({
    lists: [[airport()]],
    throwOnCreate: true,
  })
  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'location',
  }])
  expect(ran.posts()).toBe(1)
  expect(ran.locationGets()).toBe(1)
  expect(ran.staged.snapshot().part2.map).toEqual([])
  expect(ran.requests.at(-1)?.path).toBe('/api/auth/sign-out')
  quiet(ran.result.report)
})

it('turns a failure while recording the id into a stop report and still signs out', async () => {
  const ran = await runImport({
    lists: [[airport()]],
    failRecord: true,
  })
  expect(ran.result.exitCode).toBe(1)
  expect(ran.result.report).toEqual([{
    class: 'stop',
    reason: 'request-failed',
    record: 'location',
  }])
  expect(ran.locationGets()).toBe(1)
  expect(ran.requests.at(-1)?.path).toBe('/api/auth/sign-out')
  quiet(ran.result.report)
})

it('a second run skips what the first created', async () => {
  const created = location({ id: createdId, name: placeName, address: placeAddress })
  const first = await runImport({
    part2: plan([cedar, birch]),
    lists: [[airport()]],
    failSecondCreate: true,
  })
  expect(first.staged.snapshot().part2.map).toHaveLength(1)

  const second = await runImport({
    part2: first.staged.snapshot().part2,
    lists: [[airport(), created], [airport(), created, location({ id: secondId, name: secondName, address: secondAddress })]],
  })
  expect(second.posts()).toBe(1)
  expect(creates(second.requests)[0]?.body).toEqual({ name: secondName, kind: 'address', address: secondAddress })
  expect(second.staged.snapshot().part2.map.map(entry => entry.transferproId)).toEqual([createdId, secondId])
})
