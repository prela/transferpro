import type { HeldClient, HeldPartner } from '../client-partner-plan'
import type { HeldLocation } from '../location-plan'
import type { LegacyImportMode, ModeInput, ModeResult } from '../mode'
import type { LegacyImportPorts, Part2, TransportRequest, TransportResponse } from '../ports'
import type { ReportLine } from '../report'
import process from 'node:process'
import { z } from 'zod'
import { clientListSchema, officeLocationListSchema, partnerListSchema } from '../../../shared/index'
import { planClientsAndPartners } from '../client-partner-plan'
import { readDemoTenantId } from '../demo-tenant'
import { HttpTransportError } from '../http-transport'
import { planLocations, stagingTargetStop } from '../location-plan'
import { CheckConfigError, LegacyImportInterrupted } from '../operator-error'
import { parseReportLine } from '../report'

/**
 * Check mode (ADR-0066). Sign in, prove the session is the target Tenant
 * and the role is Admin or Dispatcher, read the Tenant's Locations and
 * Partners (archived ones included) and its Clients, and plan the creates.
 * Nothing is written.
 *
 * The password exists only as the prompt's return value and as the
 * sign-in body. It is not stored after that request returns.
 * Sign-out runs at the end, on an error, and on an interrupt, once the
 * sign-in request has been sent. A failed sign-in still signs out: the
 * route answers 401 when there is no session.
 */

const LOCATIONS = '/api/locations?includeArchived=true'
const PARTNERS = '/api/partners?includeArchived=true'
const CLIENTS = '/api/clients'

const SIGN_IN = '/api/auth/sign-in/email'
const SESSION = '/api/session'
const SIGN_OUT = '/api/auth/sign-out'

const sessionFields = z.object({
  tenantId: z.uuid(),
  tenantName: z.string().min(1),
  role: z.string().min(1),
})

const requestIdPattern = /^\w[\w.-]{0,127}$/

/**
 * The check, still signed in. Import writes through `send` before the
 * sign-out below, so the plan that is written is the plan just read.
 * Check itself returns that plan and writes nothing.
 */
export interface SignedCheck {
  readonly tenantId: string
  readonly server: string
  readonly part2: Part2
  readonly locations: readonly HeldLocation[]
  readonly partners: readonly HeldPartner[]
  readonly clients: readonly HeldClient[]
  readonly plan: {
    readonly lines: readonly ReportLine[]
    /** Empty when `lines` contains a stop. Locations, then Partners, then Clients. */
    readonly plannedWrites: readonly TransportRequest[]
  }
  readonly send: (
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    expectedTenantId?: string,
  ) => Promise<TransportResponse>
}

export const runCheck: LegacyImportMode = input => withSignedCheck(input, async (checked) => {
  return {
    built: true,
    report: checked.plan.lines,
    plannedWrites: checked.plan.plannedWrites,
  }
})

export async function withSignedCheck(
  { args, ports }: ModeInput,
  afterPlan: (checked: SignedCheck) => Promise<ModeResult>,
): Promise<ModeResult> {
  if (args.tenantId === undefined || args.server === undefined)
    throw new CheckConfigError()
  const tenantId = args.tenantId
  const server = args.server

  const abort = new AbortController()
  const onSigint = () => abort.abort()
  process.once('SIGINT', onSigint)

  let signInSent = false
  let interrupted = false
  let failureRecord: 'session' | 'location' | 'partner' | 'client' = 'session'
  let result: ModeResult = { built: true, report: [] }

  try {
    result = await signedRun()
  }
  catch (error) {
    if (abort.signal.aborted || error instanceof LegacyImportInterrupted) {
      interrupted = true
    }
    else if (error instanceof HttpTransportError && error.reason === 'retry-after-too-long') {
      result = stopped(failureLine('retry-after-too-long', error.status, error.requestId, failureRecord))
    }
    else if (error instanceof HttpTransportError && error.reason === 'network') {
      result = stopped(failureLine('request-failed', undefined, undefined, failureRecord))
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
      if (!interrupted && extra) {
        const report = [...result.report, extra]
        // A failed sign-out is a stop. The creates are not a plan the
        // import may send.
        const plannedWrites = result.plannedWrites === undefined || report.some(line => line.class === 'stop')
          ? []
          : result.plannedWrites
        result = {
          built: true,
          report,
          ...(result.plannedWrites === undefined ? {} : { plannedWrites }),
        }
      }
    }
  }

  if (interrupted)
    throw new LegacyImportInterrupted()
  return result

  async function signedRun(): Promise<ModeResult> {
    /**
     * One office request. `expectedTenantId` is set on a write. A read
     * omits it. The signal lets an interrupt abort the request in flight
     * so the sign-out is not stuck behind it.
     */
    function send(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, expectedTenantId?: string) {
      return untilAbort(ports.transport.send({
        method,
        path,
        ...(body === undefined ? {} : { body }),
        ...(expectedTenantId === undefined ? {} : { expectedTenantId }),
        signal: abort.signal,
      }), abort.signal)
    }

    const email = await untilAbort(ports.terminal.promptEmail(), abort.signal)
    const password = await untilAbort(ports.terminal.promptPassword(), abort.signal)
    signInSent = true
    const signed = await send('POST', SIGN_IN, { email, password })
    if (signed.status !== 200)
      return stopped(requestFailed(signed))

    const session = await send('GET', SESSION)
    if (session.status === 409)
      return stopped(sessionStop('no-active-tenant', session))
    if (session.status !== 200)
      return stopped(requestFailed(session))

    const parsed = sessionFields.safeParse(session.body)
    if (!parsed.success)
      return stopped(requestFailed(session))
    if (parsed.data.tenantId !== tenantId)
      return stopped(sessionStop('active-tenant-mismatch', session))
    if (parsed.data.role !== 'admin' && parsed.data.role !== 'dispatcher')
      return stopped(sessionStop('role-refused', session))
    if (tenantId === await readDemoTenantId())
      return stopped(sessionStop('demo-tenant', session))

    const confirmed = await untilAbort(ports.terminal.confirm({
      tenantName: parsed.data.tenantName,
      role: parsed.data.role,
    }), abort.signal)
    if (!confirmed)
      return stopped(sessionStop('confirmation-refused', session))

    const part2 = await ports.staging.readPart2()
    const foreign = stagingTargetStop({ map: part2.map, target: part2.target, run: { tenantId, server } })
    if (foreign !== undefined)
      return { built: true, report: [foreign], plannedWrites: [] }

    // Archived rows are part of "what the Tenant holds" (ADR-0066).
    failureRecord = 'location'
    const listed = await send('GET', LOCATIONS)
    if (listed.status !== 200)
      return { built: true, report: [requestFailed(listed, 'location')], plannedWrites: [] }
    const catalogue = officeLocationListSchema.safeParse(listed.body)
    if (!catalogue.success)
      return { built: true, report: [requestFailed(listed, 'location')], plannedWrites: [] }

    const locations = catalogue.data.locations.map(location => ({
      id: location.id,
      name: location.name,
      kind: location.kind,
      address: location.address,
      iata: location.iata,
      archivedAt: location.archivedAt,
    }))
    const locationsPlanned = planLocations({
      tenantId,
      plan: part2.locationPlan,
      map: part2.map,
      locations,
    })

    // Archived Partners are part of "what the Tenant holds" (ADR-0066).
    failureRecord = 'partner'
    const partnersListed = await send('GET', PARTNERS)
    if (partnersListed.status !== 200)
      return { built: true, report: [requestFailed(partnersListed, 'partner')], plannedWrites: [] }
    const partnerCatalogue = partnerListSchema.safeParse(partnersListed.body)
    if (!partnerCatalogue.success)
      return { built: true, report: [requestFailed(partnersListed, 'partner')], plannedWrites: [] }
    const partners = partnerCatalogue.data.partners.map(partner => ({
      id: partner.id,
      name: partner.name,
      archivedAt: partner.archivedAt,
    }))

    failureRecord = 'client'
    const clientsListed = await send('GET', CLIENTS)
    if (clientsListed.status !== 200)
      return { built: true, report: [requestFailed(clientsListed, 'client')], plannedWrites: [] }
    const clientCatalogue = clientListSchema.safeParse(clientsListed.body)
    if (!clientCatalogue.success)
      return { built: true, report: [requestFailed(clientsListed, 'client')], plannedWrites: [] }
    // The list carries who last changed the card. That name stays off the plan.
    const clients = clientCatalogue.data.clients.map(client => ({
      id: client.id,
      name: client.name,
      kind: client.kind,
    }))

    const parties = planClientsAndPartners({
      tenantId,
      plan: part2.clientPartnerPlan,
      map: part2.map,
      clients,
      partners,
    })
    const lines = [...locationsPlanned.lines, ...parties.lines]
    const blocked = lines.some(line => line.class === 'stop')
    // Import writes from this same session. Check returns the plan.
    return afterPlan({
      tenantId,
      server,
      part2,
      locations,
      partners,
      clients,
      plan: {
        lines,
        plannedWrites: blocked ? [] : [...locationsPlanned.plannedWrites, ...parties.plannedWrites],
      },
      send,
    })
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
      return failureLine('retry-after-too-long', error.status, error.requestId, 'session')
    return failureLine('request-failed', undefined, undefined, 'session')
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

function requestFailed(response: TransportResponse, record: 'session' | 'location' | 'partner' | 'client' = 'session'): ReportLine {
  return failureLine('request-failed', response.status, readRequestId(response), record)
}

function failureLine(
  reason: 'request-failed' | 'retry-after-too-long',
  status: number | undefined,
  requestId: string | undefined,
  record: 'session' | 'location' | 'partner' | 'client',
): ReportLine {
  const validStatus = status !== undefined && status >= 100 && status <= 599 ? status : undefined
  const validId = requestId !== undefined && requestIdPattern.test(requestId) ? requestId : undefined
  return parseReportLine({
    class: 'stop',
    reason,
    record,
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
