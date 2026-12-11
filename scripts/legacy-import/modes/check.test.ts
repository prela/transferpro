import type { TransportRequest, TransportResponse } from '../ports'
import { expect, it } from 'vitest'
import { fakePorts, fakeStagingStore, fakeTransport } from '../fakes'
import { HttpTransportError } from '../http-transport'
import { CheckConfigError } from '../operator-error'
import { runLegacyImport } from '../run'
import { createTerminal } from '../terminal'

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

function scripted(responses: readonly TransportResponse[]) {
  let index = 0
  const transport = fakeTransport(async (request) => {
    if (request.path === '/api/auth/sign-out')
      return { status: 200, headers: { 'x-request-id': 'req-out' }, body: null }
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
}) {
  const staged = fakeStagingStore()
  const parts = scripted(responses)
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

it('signs in from the prompt, confirms the Tenant and the role, signs out, and writes nothing', async () => {
  const dispatcher = await run([
    { status: 200, headers: {}, body: { email: sessionMail } },
    session('dispatcher'),
  ])
  expect(dispatcher.result).toEqual({ exitCode: 0, message: '', report: [] })
  expect(dispatcher.prompts).toEqual(['email', 'password', 'confirm'])
  expect(dispatcher.seen).toEqual([{ tenantName, role: 'dispatcher' }])
  expect(paths(dispatcher.requests)).toEqual([
    'POST /api/auth/sign-in/email',
    'GET /api/session',
    'POST /api/auth/sign-out',
  ])
  expect(dispatcher.requests[0]?.body).toEqual({ email, password: 'from-the-prompt' })
  expect(JSON.stringify(dispatcher.result)).not.toContain(password)
  expect(JSON.stringify(dispatcher.result)).not.toContain(sessionMail)
  expect(JSON.stringify(dispatcher.result)).not.toContain(tenantName)
  expect(dispatcher.staged.snapshot().part1).toEqual([])
  expect(dispatcher.requests.some(request => request.expectedTenantId !== undefined)).toBe(false)

  const admin = await run([
    { status: 200, headers: {}, body: null },
    session('admin'),
  ])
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
