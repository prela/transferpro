import type { LegacyImportMode, ModeResult } from '../mode'
import type { LegacyImportPorts, TransportResponse } from '../ports'
import type { ReportLine } from '../report'
import process from 'node:process'
import { z } from 'zod'
import { readDemoTenantId } from '../demo-tenant'
import { HttpTransportError } from '../http-transport'
import { CheckConfigError, LegacyImportInterrupted } from '../operator-error'
import { parseReportLine } from '../report'

/**
 * The first part of check mode (ADR-0066). Sign in, prove the session is
 * the target Tenant and the role is Admin or Dispatcher, then sign out.
 * Nothing is written. The plan is a later ticket.
 *
 * The password exists only as the prompt's return value and as the
 * sign-in body. It is not stored after that request returns.
 * Sign-out runs at the end, on an error, and on an interrupt, once the
 * sign-in request has been sent. A failed sign-in still signs out: the
 * route answers 401 when there is no session.
 */

const SIGN_IN = '/api/auth/sign-in/email'
const SESSION = '/api/session'
const SIGN_OUT = '/api/auth/sign-out'

const sessionFields = z.object({
  tenantId: z.uuid(),
  tenantName: z.string().min(1),
  role: z.string().min(1),
})

const requestIdPattern = /^\w[\w.-]{0,127}$/

export const runCheck: LegacyImportMode = async ({ args, ports }) => {
  if (args.tenantId === undefined || args.server === undefined)
    throw new CheckConfigError()

  const abort = new AbortController()
  const onSigint = () => abort.abort()
  process.once('SIGINT', onSigint)

  let signInSent = false
  let interrupted = false
  let result: ModeResult = { built: true, report: [] }

  try {
    result = await signedRun()
  }
  catch (error) {
    if (abort.signal.aborted || error instanceof LegacyImportInterrupted) {
      interrupted = true
    }
    else if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long') {
      result = stopped(failureLine('retry-after-too-long', error.status, error.requestId))
    }
    else if (error instanceof HttpTransportError && error.reason === 'network') {
      result = stopped(failureLine('request-failed', undefined, undefined))
    }
    else {
      throw error
    }
  }
  finally {
    process.off('SIGINT', onSigint)
    // ADR-0066: an error stops the run with a sign-out. That includes a
    // refused sign-in and an interrupt while the request is still open.
    if (signInSent) {
      const extra = await signOut(ports)
      if (!interrupted && extra)
        result = { built: true, report: [...result.report, extra] }
    }
  }

  if (interrupted)
    throw new LegacyImportInterrupted()
  return result

  async function signedRun(): Promise<ModeResult> {
    function send(method: 'GET' | 'POST', path: string, body?: unknown) {
      return ports.transport.send({
        method,
        path,
        ...(body === undefined ? {} : { body }),
        signal: abort.signal,
      })
    }

    const email = await untilAbort(ports.terminal.promptEmail(), abort.signal)
    const password = await untilAbort(ports.terminal.promptPassword(), abort.signal)
    signInSent = true
    const signed = await untilAbort(send('POST', SIGN_IN, { email, password }), abort.signal)
    if (signed.status !== 200)
      return stopped(requestFailed(signed))

    const session = await untilAbort(send('GET', SESSION), abort.signal)
    if (session.status === 409)
      return stopped(sessionStop('no-active-tenant', session))
    if (session.status !== 200)
      return stopped(requestFailed(session))

    const parsed = sessionFields.safeParse(session.body)
    if (!parsed.success)
      return stopped(requestFailed(session))
    if (parsed.data.tenantId !== args.tenantId)
      return stopped(sessionStop('active-tenant-mismatch', session))
    if (parsed.data.role !== 'admin' && parsed.data.role !== 'dispatcher')
      return stopped(sessionStop('role-refused', session))
    if (args.tenantId === await readDemoTenantId())
      return stopped(sessionStop('demo-tenant', session))

    const confirmed = await untilAbort(ports.terminal.confirm({
      tenantName: parsed.data.tenantName,
      role: parsed.data.role,
    }), abort.signal)
    if (!confirmed)
      return stopped(sessionStop('confirmation-refused', session))
    return { built: true, report: [] }
  }
}

async function signOut(ports: LegacyImportPorts): Promise<ReportLine | undefined> {
  try {
    const response = await ports.transport.send({
      method: 'POST',
      path: SIGN_OUT,
      body: {},
    })
    if (response.status === 200 || response.status === 204 || response.status === 401)
      return undefined
    return requestFailed(response)
  }
  catch (error) {
    if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long')
      return failureLine('retry-after-too-long', error.status, error.requestId)
    return failureLine('request-failed', undefined, undefined)
  }
}

function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted)
    return Promise.reject(new LegacyImportInterrupted())
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new LegacyImportInterrupted())
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

function stopped(reportLine: ReportLine): ModeResult {
  return { built: true, report: [reportLine] }
}

function sessionStop(reason: 'no-active-tenant' | 'active-tenant-mismatch' | 'role-refused' | 'demo-tenant' | 'confirmation-refused', response: TransportResponse): ReportLine {
  const record = reason === 'no-active-tenant' || reason === 'role-refused' ? 'session' : 'tenant'
  const id = readRequestId(response)
  return parseReportLine({
    class: 'stop',
    reason,
    record,
    ...(reason === 'no-active-tenant' ? { status: 409 } : {}),
    ...(id === undefined ? {} : { requestId: id }),
  })
}

function requestFailed(response: TransportResponse): ReportLine {
  return failureLine('request-failed', response.status, readRequestId(response))
}

function failureLine(reason: 'request-failed' | 'retry-after-too-long', status: number | undefined, requestId: string | undefined): ReportLine {
  const validStatus = status !== undefined && status >= 100 && status <= 599 ? status : undefined
  const validId = requestId !== undefined && requestIdPattern.test(requestId) ? requestId : undefined
  return parseReportLine({
    class: 'stop',
    reason,
    record: 'session',
    ...(validStatus === undefined ? {} : { status: validStatus }),
    ...(validId === undefined ? {} : { requestId: validId }),
  })
}

function readRequestId(response: TransportResponse): string | undefined {
  const header = response.headers['x-request-id']
  const body = response.body
  const fromBody = isRecord(body) && typeof body.request_id === 'string' ? body.request_id : undefined
  const candidate = header ?? fromBody
  if (candidate !== undefined && requestIdPattern.test(candidate))
    return candidate
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
