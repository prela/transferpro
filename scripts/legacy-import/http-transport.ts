import type { Transport, TransportRequest, TransportResponse } from './ports'
import { Buffer } from 'node:buffer'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { applyOfficeClaim } from '../../shared/index'

/**
 * The real transport (ADR-0066). The session cookie lives in this closure
 * and is never written to a file. `fetch` cannot set Origin, and Better
 * Auth refuses a cookied sign-in without one, so the default exchange uses
 * `node:http`. An office write gains the expected-Tenant claim. Sign-in
 * does not: `applyOfficeClaim` leaves every other request alone.
 *
 * Requests run one at a time. The pause is 250 ms between them. A request
 * is retried at most three times, and only on 429, 502, 503, and 504.
 * `Retry-After` is honoured up to 60 seconds. A longer wait stops the run.
 * Any other failure stops at once.
 */

const REQUEST_PAUSE_MS = 250
const MAX_RETRIES = 3
const MAX_RETRY_AFTER_MS = 60_000
const RETRYABLE = new Set([429, 502, 503, 504])

export interface HttpExchangeRequest {
  readonly method: 'GET' | 'POST' | 'PUT'
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
  /** The run's interrupt. Sign-out does not carry one. */
  readonly signal?: AbortSignal
}

export interface HttpExchangeResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly setCookie?: readonly string[]
  readonly body: unknown
}

export type HttpExchange = (request: HttpExchangeRequest) => Promise<HttpExchangeResponse>

export class HttpTransportError extends Error {
  readonly reason: 'insecure-server' | 'password-in-server' | 'retry-after-too-long' | 'network'
  readonly status?: number
  readonly requestId?: string

  constructor(reason: HttpTransportError['reason'], details?: { readonly status?: number, readonly requestId?: string }) {
    super(transportMessage(reason))
    this.name = 'HttpTransportError'
    this.reason = reason
    this.status = details?.status
    this.requestId = details?.requestId
  }
}

function transportMessage(reason: HttpTransportError['reason']): string {
  if (reason === 'insecure-server')
    return 'The server address must be HTTPS, or localhost.'
  if (reason === 'password-in-server')
    return 'The server address must not include a password.'
  if (reason === 'retry-after-too-long')
    return 'The server asked for a wait longer than 60 seconds.'
  return 'The request could not be sent.'
}

export function serverAddressAllowed(server: string): boolean {
  let url: URL
  try {
    url = new URL(server)
  }
  catch {
    return false
  }
  if (url.username !== '' || url.password !== '')
    return false
  if (url.protocol === 'https:')
    return true
  if (url.protocol !== 'http:')
    return false
  const host = url.hostname
  // Node reports an IPv6 hostname with the brackets still on it.
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
}

export function createHttpTransport(input: {
  readonly server: string
  readonly tenantId: string
  readonly exchange?: HttpExchange
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}): Transport {
  const sleep = input.sleep ?? delay
  const now = input.now ?? Date.now
  const exchange = input.exchange ?? nodeExchange(input.server)
  const jar = new Map<string, string>()
  let chain = Promise.resolve()
  let lastFinished: number | undefined

  return {
    send(request) {
      const run = chain.then(() => deliver(request))
      chain = run.then(() => undefined, () => undefined)
      return run
    },
  }

  async function deliver(request: TransportRequest): Promise<TransportResponse> {
    // A request that stops still counts, so the next one keeps the pause.
    try {
      refuseServer(input.server)
      let retryWait = REQUEST_PAUSE_MS
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        if (attempt === 0)
          await pace(request.signal)
        else
          await pause(retryWait, request.signal)

        let response: HttpExchangeResponse
        try {
          response = await exchange(outgoing(request))
        }
        catch {
          throw new HttpTransportError('network')
        }
        remember(response.setCookie ?? [])
        if (!RETRYABLE.has(response.status) || attempt === MAX_RETRIES) {
          return toResponse(response)
        }
        const wait = retryDelayMs(headerValue(response.headers, 'retry-after'), now())
        if (wait === 'too-long') {
          throw new HttpTransportError('retry-after-too-long', {
            status: response.status,
            requestId: requestIdOf(response),
          })
        }
        retryWait = Math.max(REQUEST_PAUSE_MS, wait ?? 0)
      }
      throw new HttpTransportError('network')
    }
    finally {
      lastFinished = now()
    }
  }

  async function pace(signal?: AbortSignal): Promise<void> {
    if (lastFinished === undefined)
      return
    const wait = REQUEST_PAUSE_MS - (now() - lastFinished)
    if (wait > 0)
      await pause(wait, signal)
  }

  /**
   * The injected sleep is for tests that do not pass a signal. A signal
   * uses a timer that is cleared on abort, so a 60 second Retry-After
   * cannot hold the following sign-out.
   */
  function pause(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted)
      return Promise.reject(new HttpTransportError('network'))
    if (signal === undefined)
      return sleep(ms)
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>
      const onAbort = () => {
        clearTimeout(timer)
        reject(new HttpTransportError('network'))
      }
      timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  function outgoing(request: TransportRequest): HttpExchangeRequest {
    const url = new URL(request.path, input.server)
    const headers = new Headers()
    headers.set('origin', url.origin)
    const cookie = cookieHeader()
    if (cookie.length > 0)
      headers.set('cookie', cookie)
    const claimed = applyOfficeClaim({
      method: request.method,
      url: url.toString(),
      headers,
      body: request.body,
    }, input.tenantId)
    const body = serialise(claimed.body)
    const record = headerRecord(claimed.headers)
    if (body !== undefined) {
      record['content-type'] = 'application/json'
      record['content-length'] = String(Buffer.byteLength(body))
    }
    return {
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: record,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(body === undefined ? {} : { body }),
    }
  }

  function cookieHeader(): string {
    return [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  function remember(setCookie: readonly string[]): void {
    for (const line of setCookie) {
      const pair = line.split(';', 1)[0] ?? ''
      const eq = pair.indexOf('=')
      if (eq <= 0)
        continue
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      if (name.length === 0)
        continue
      if (value.length === 0 || /max-age=0/i.test(line))
        jar.delete(name)
      else
        jar.set(name, value)
    }
  }
}

function refuseServer(server: string): void {
  let url: URL
  try {
    url = new URL(server)
  }
  catch {
    throw new HttpTransportError('insecure-server')
  }
  if (url.username !== '' || url.password !== '')
    throw new HttpTransportError('password-in-server')
  if (!serverAddressAllowed(server))
    throw new HttpTransportError('insecure-server')
}

function serialise(body: unknown): string | undefined {
  if (body === undefined)
    return undefined
  if (typeof body === 'string')
    return body
  return JSON.stringify(body)
}

function headerRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {}
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value
  })
  return record
}

function headerValue(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  const value = headers[name.toLowerCase()]
  return value === undefined || value.length === 0 ? undefined : value
}

/**
 * Seconds, or an HTTP date. Missing or unreadable means the pace alone.
 * More than 60 seconds is a stop, and the caller does not sleep it.
 */
function retryDelayMs(header: string | undefined, nowMs: number): number | 'too-long' | undefined {
  if (header === undefined)
    return undefined
  if (/^\d+(?:\.\d+)?$/.test(header)) {
    const ms = Math.ceil(Number(header) * 1000)
    if (ms > MAX_RETRY_AFTER_MS)
      return 'too-long'
    return ms
  }
  const when = Date.parse(header)
  if (Number.isNaN(when))
    return undefined
  const delay = when - nowMs
  if (delay > MAX_RETRY_AFTER_MS)
    return 'too-long'
  return Math.max(0, delay)
}

function requestIdOf(response: HttpExchangeResponse): string | undefined {
  const header = headerValue(response.headers, 'x-request-id')
  const body = response.body
  const fromBody = isRecord(body) && typeof body.request_id === 'string' ? body.request_id : undefined
  const candidate = header ?? fromBody
  if (candidate !== undefined && /^\w[\w.-]{0,127}$/.test(candidate))
    return candidate
  return undefined
}

function toResponse(response: HttpExchangeResponse): TransportResponse {
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(response.headers)) {
    if (key.toLowerCase() === 'set-cookie')
      continue
    headers[key.toLowerCase()] = value
  }
  const requestId = requestIdOf(response)
  if (requestId !== undefined)
    headers['x-request-id'] = requestId
  return { status: response.status, headers, body: response.body }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * One HTTP request. Origin is set because a browser would send it and
 * Better Auth checks it. The cookie from the jar is already on `headers`.
 */
function nodeExchange(server: string): HttpExchange {
  return request => new Promise((resolve, reject) => {
    if (request.signal?.aborted) {
      reject(new Error('aborted'))
      return
    }
    const url = new URL(request.path, server)
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest
    let req: ReturnType<typeof send>
    const onAbort = () => {
      req.destroy()
      reject(new Error('aborted'))
    }
    req = send(url, {
      method: request.method,
      headers: request.headers,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let body: unknown = null
        if (text.length > 0) {
          try {
            body = JSON.parse(text) as unknown
          }
          catch {
            body = null
          }
        }
        const headers: Record<string, string> = {}
        for (const [key, value] of Object.entries(res.headers)) {
          if (key === 'set-cookie')
            continue
          if (typeof value === 'string')
            headers[key] = value
          else if (Array.isArray(value) && typeof value[0] === 'string')
            headers[key] = value.join(', ')
        }
        request.signal?.removeEventListener('abort', onAbort)
        resolve({
          status: res.statusCode ?? 0,
          headers,
          setCookie: res.headers['set-cookie'] ?? [],
          body,
        })
      })
    })
    request.signal?.addEventListener('abort', onAbort, { once: true })
    req.on('error', (error) => {
      request.signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    if (request.body !== undefined)
      req.write(request.body)
    req.end()
  })
}
