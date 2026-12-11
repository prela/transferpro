import type { HttpExchange, HttpExchangeResponse } from './http-transport'
import { createServer } from 'node:http'
import { expect, it } from 'vitest'
import { createHttpTransport, HttpTransportError } from './http-transport'

/**
 * The real transport's public send. Expected pauses and statuses are the
 * numbers from ADR-0066, not the constants the adapter names.
 */

const tenantId = '11111111-1111-4111-8111-111111111111'
const otherId = '33333333-3333-4333-8333-333333333333'
const clientId = '22222222-2222-4222-8222-222222222222'

function ok(status = 200): HttpExchangeResponse {
  return { status, headers: {}, body: null }
}

function transportFor(exchange: HttpExchange, sleeps: number[], server = 'https://import.example.test') {
  return createHttpTransport({
    server,
    tenantId,
    exchange,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    now: () => 1_700_000_000_000,
  })
}

it('adds the expected-Tenant claim on an office write and leaves a read and a sign-in alone', async () => {
  const seen: Array<{ path: string, headers: Readonly<Record<string, string>>, body?: string }> = []
  const sleeps: number[] = []
  const transport = transportFor(async (request) => {
    seen.push({ path: request.path, headers: request.headers, body: request.body })
    return ok(201)
  }, sleeps)

  await transport.send({
    method: 'POST',
    path: '/api/locations',
    body: { name: 'North Yard' },
    expectedTenantId: otherId,
  })
  await transport.send({ method: 'PUT', path: `/api/clients/${clientId}/note`, body: { note: 'kept' } })
  await transport.send({ method: 'GET', path: '/api/session' })
  await transport.send({
    method: 'POST',
    path: '/api/auth/sign-in/email',
    body: { email: 'operator@example.test', password: 'prompt-secret' },
  })

  const location = JSON.parse(seen[0]?.body ?? '{}') as { expectedTenantId?: string, name?: string }
  expect(location).toEqual({ name: 'North Yard', expectedTenantId: tenantId })
  expect(seen[0]?.headers['x-expected-tenant-id']).toBe(tenantId)
  expect(JSON.stringify(seen[0])).not.toContain(otherId)

  const note = JSON.parse(seen[1]?.body ?? '{}') as { expectedTenantId?: string }
  expect(note.expectedTenantId).toBe(tenantId)
  expect(seen[1]?.headers['x-expected-tenant-id']).toBe(tenantId)

  expect(seen[2]?.body).toBeUndefined()
  expect(seen[2]?.headers['x-expected-tenant-id']).toBeUndefined()

  const signIn = JSON.parse(seen[3]?.body ?? '{}') as { expectedTenantId?: string, password?: string }
  expect(signIn).toEqual({ email: 'operator@example.test', password: 'prompt-secret' })
  expect(seen[3]?.headers['x-expected-tenant-id']).toBeUndefined()
  expect(sleeps).toEqual([250, 250, 250])
})

it('keeps the session cookie in memory and does not return it to the caller', async () => {
  const seen: string[] = []
  const sleeps: number[] = []
  const transport = transportFor(async (request): Promise<HttpExchangeResponse> => {
    seen.push(request.headers.cookie ?? '')
    if (seen.length === 1) {
      return {
        status: 200,
        headers: { 'set-cookie': 'session_token=in-memory-cookie; HttpOnly' },
        setCookie: ['session_token=in-memory-cookie; HttpOnly'],
        body: { token: 'should-not-leave' },
      }
    }
    return {
      status: 200,
      headers: {},
      setCookie: ['session_token=; Max-Age=0'],
      body: null,
    }
  }, sleeps)

  const first = await transport.send({ method: 'POST', path: '/api/auth/sign-in/email', body: { email: 'operator@example.test', password: 'prompt-secret' } })
  const second = await transport.send({ method: 'POST', path: '/api/auth/sign-out', body: {} })

  expect(seen).toEqual(['', 'session_token=in-memory-cookie'])
  expect(JSON.stringify(first)).not.toContain('in-memory-cookie')
  expect(JSON.stringify(second)).not.toContain('in-memory-cookie')
  expect(JSON.stringify(first.headers)).not.toContain('set-cookie')
})

it('retries only 429, 502, 503, and 504, at most three times, and pauses 250 ms', async () => {
  const statuses = [503, 429, 502, 504]
  let calls = 0
  const sleeps: number[] = []
  const transport = transportFor(async () => {
    const status = statuses[calls] ?? 200
    calls += 1
    return {
      status,
      headers: { 'x-request-id': 'req-retry' },
      body: { request_id: 'req-retry' },
    }
  }, sleeps)

  const response = await transport.send({ method: 'GET', path: '/api/session' })
  expect(response.status).toBe(504)
  expect(calls).toBe(4)
  expect(sleeps).toEqual([250, 250, 250])

  calls = 0
  const once = transportFor(async () => {
    calls += 1
    return ok(500)
  }, [])
  expect((await once.send({ method: 'GET', path: '/api/session' })).status).toBe(500)
  expect(calls).toBe(1)
})

it('honours Retry-After up to 60 seconds and stops when the wait is longer', async () => {
  const sleeps: number[] = []
  let calls = 0
  const transport = transportFor(async () => {
    calls += 1
    return { status: 429, headers: { 'retry-after': calls === 1 ? '2' : '0' }, body: null }
  }, sleeps)
  expect((await transport.send({ method: 'GET', path: '/api/session' })).status).toBe(429)
  expect(sleeps[0]).toBe(2000)

  const now = 1_700_000_000_000
  const dated = createHttpTransport({
    server: 'https://import.example.test',
    tenantId,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    now: () => now,
    exchange: async () => ({
      status: 503,
      headers: { 'retry-after': new Date(now + 60_000).toUTCString(), 'x-request-id': 'req-date' },
      body: null,
    }),
  })
  sleeps.length = 0
  await dated.send({ method: 'GET', path: '/api/session' })
  expect(sleeps[0]).toBe(60_000)

  let refused = 0
  const tooLong = createHttpTransport({
    server: 'https://import.example.test',
    tenantId,
    sleep: async () => {
      throw new Error('slept')
    },
    now: () => now,
    exchange: async () => {
      refused += 1
      return {
        status: 429,
        headers: { 'retry-after': '61', 'x-request-id': 'req-long' },
        body: { request_id: 'req-long' },
      }
    },
  })
  const error = await tooLong.send({ method: 'GET', path: '/api/session' }).then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(HttpTransportError)
  expect(error).toMatchObject({ reason: 'retry-after-too-long', status: 429, requestId: 'req-long' })
  expect((error as Error).message).toBe('The server asked for a wait longer than 60 seconds.')
  expect(refused).toBe(1)
})

it('sends one request at a time', async () => {
  let calls = 0
  let release: (response: HttpExchangeResponse) => void = () => {}
  const gate = new Promise<HttpExchangeResponse>((resolve) => {
    release = resolve
  })
  const sleeps: number[] = []
  const transport = transportFor(async () => {
    calls += 1
    if (calls === 1)
      return gate
    return ok()
  }, sleeps)

  const first = transport.send({ method: 'GET', path: '/api/session' })
  const second = transport.send({ method: 'GET', path: '/api/locations' })
  await new Promise(resolve => setImmediate(resolve))
  expect(calls).toBe(1)
  release(ok(204))
  await Promise.all([first, second])
  expect(calls).toBe(2)
  expect(sleeps).toEqual([250])
})

it('refuses a server that is not HTTPS, except localhost, and refuses a password in the address', async () => {
  let calls = 0
  const exchange: HttpExchange = async () => {
    calls += 1
    return ok()
  }
  const refused = createHttpTransport({ server: 'http://import.example.test', tenantId, exchange })
  await expect(refused.send({ method: 'GET', path: '/api/session' })).rejects.toThrow('The server address must be HTTPS, or localhost.')

  const secret = 'slice617-url-secret'
  const hidden = createHttpTransport({ server: `https://user:${secret}@import.example.test`, tenantId, exchange })
  const error = await hidden.send({ method: 'GET', path: '/api/session' }).then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(HttpTransportError)
  expect((error as Error).message).toBe('The server address must not include a password.')
  expect((error as Error).message).not.toContain(secret)
  expect(calls).toBe(0)

  const local = createHttpTransport({ server: 'http://127.0.0.1:3000', tenantId, exchange })
  expect((await local.send({ method: 'GET', path: '/api/session' })).status).toBe(200)
  const named = createHttpTransport({ server: 'http://localhost:3000', tenantId, exchange })
  expect((await named.send({ method: 'GET', path: '/api/session' })).status).toBe(200)
  const v6 = createHttpTransport({ server: 'http://[::1]:3000', tenantId, exchange })
  expect((await v6.send({ method: 'GET', path: '/api/session' })).status).toBe(200)
  expect(calls).toBe(3)
})

it('stops at once when the exchange fails, and does not retry', async () => {
  let calls = 0
  const transport = transportFor(async () => {
    calls += 1
    throw new Error('socket failed: prompt-secret')
  }, [])
  const error = await transport.send({ method: 'GET', path: '/api/session' }).then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(HttpTransportError)
  expect((error as HttpTransportError).reason).toBe('network')
  expect((error as Error).message).toBe('The request could not be sent.')
  expect((error as Error).message).not.toContain('prompt-secret')
  expect(calls).toBe(1)
})

it('talks HTTP, sets Origin, and keeps the cookie out of the response', async () => {
  const seen: string[] = []
  const server = createServer((req, res) => {
    seen.push(`${req.headers.origin ?? ''}|${req.headers.cookie ?? ''}`)
    if (req.url === '/api/auth/sign-in/email') {
      res.setHeader('set-cookie', 'session_token=live-cookie; HttpOnly')
      res.end(JSON.stringify({ ok: true }))
      return
    }
    res.end('{}')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  try {
    const transport = createHttpTransport({
      server: `http://127.0.0.1:${port}`,
      tenantId,
      sleep: async () => {},
    })
    const signed = await transport.send({
      method: 'POST',
      path: '/api/auth/sign-in/email',
      body: { email: 'operator@example.test', password: 'prompt-secret' },
    })
    const next = await transport.send({ method: 'GET', path: '/api/session' })
    expect(signed.status).toBe(200)
    expect(signed.body).toEqual({ ok: true })
    expect(JSON.stringify(signed)).not.toContain('live-cookie')
    expect(JSON.stringify(next)).not.toContain('live-cookie')
    expect(seen).toEqual([
      `http://127.0.0.1:${port}|`,
      `http://127.0.0.1:${port}|session_token=live-cookie`,
    ])
  }
  finally {
    await new Promise(resolve => server.close(() => resolve(undefined)))
  }
})

it('aborts a hanging request so sign-out is not stuck behind it', async () => {
  let calls = 0
  const server = createServer((_req, res) => {
    calls += 1
    if (calls === 1)
      return
    res.end('{}')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  const controller = new AbortController()
  try {
    const transport = createHttpTransport({
      server: `http://127.0.0.1:${port}`,
      tenantId,
      sleep: async () => {},
    })
    const hanging = transport.send({ method: 'GET', path: '/api/session', signal: controller.signal })
    await new Promise(resolve => setTimeout(resolve, 30))
    controller.abort()
    await expect(hanging).rejects.toBeInstanceOf(HttpTransportError)
    const next = await transport.send({ method: 'GET', path: '/api/session' })
    expect(next.status).toBe(200)
    expect(calls).toBe(2)
  }
  finally {
    await new Promise(resolve => server.close(() => resolve(undefined)))
  }
})

it('does not finish a 60 second Retry-After after an interrupt', async () => {
  const controller = new AbortController()
  let calls = 0
  const transport = createHttpTransport({
    server: 'https://import.example.test',
    tenantId,
    exchange: async () => {
      calls += 1
      setTimeout(() => controller.abort(), 20)
      return { status: 503, headers: { 'retry-after': '60' }, body: null }
    },
  })
  const started = Date.now()
  await expect(transport.send({
    method: 'GET',
    path: '/api/session',
    signal: controller.signal,
  })).rejects.toBeInstanceOf(HttpTransportError)
  expect(Date.now() - started).toBeLessThan(2_000)
  expect(calls).toBe(1)
})
