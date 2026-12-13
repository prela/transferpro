import type { AppEnv, JobQueue, Logger } from '../../../core/index'
import type { Mailer } from '../../tenancy'
import type { FlightStatusCycle, FlightStatusPort } from './flight-landing'
import pg from 'pg'
import { z } from 'zod'
import { FLIGHT_ASK_EVERY_MINUTES } from '../../../../shared'
import { getLogger, loadAppEnv } from '../../../core/index'
import { createPgBossJobQueue } from '../../../core/infrastructure'
import { mailerForApp } from '../../tenancy'
import { fetchFlightStatusCycle, flightStatusForApp, refreshFlightLandings } from './flight-landing'

/**
 * The last two cycles, keyed by the cycle instant. A job reads only its own.
 * One registration is one process. A second process would fetch again.
 */
interface FlightStatusMemory {
  remember: (cycle: FlightStatusCycle) => void
  read: (at: Date) => FlightStatusCycle | null
}

function createFlightStatusMemory(): FlightStatusMemory {
  const byInstant = new Map<number, FlightStatusCycle>()
  return {
    remember(cycle) {
      byInstant.set(cycle.at.getTime(), cycle)
      const instants = [...byInstant.keys()].sort((left, right) => left - right)
      for (const instant of instants.slice(0, Math.max(0, instants.length - 2)))
        byInstant.delete(instant)
    },
    read(at) {
      return byInstant.get(at.getTime()) ?? null
    },
  }
}

/**
 * Recurring tick. Its payload is empty: no flight number, guest name, or code.
 * It is not one Tenant. Each due Tenant is a separate job on the ask queue.
 */
export const FLIGHT_LANDING_TICK = 'flight-landing'

/** One Tenant, stamped on the envelope at enqueue. The handler does not choose the id. */
export const FLIGHT_LANDING_ASK = 'flight-landing-ask'

const askedAtSchema = z.object({
  askedAt: z.iso.datetime(),
})

let started = false

/**
 * Register the 15-minute tick and the per-Tenant worker on the JobQueue port.
 * The tick lists Tenant ids and publishes one ask each. That job's envelope
 * carries the tenant and, when a request is open, the request id. The port
 * restores the id before it opens the session. A tick has no request, so
 * none is invented.
 */
export async function registerFlightLanding(
  queue: JobQueue,
  options: {
    readonly log: Logger
    readonly status: FlightStatusPort
    readonly notices: Pick<Mailer, 'notifyArrivalMoved' | 'notifyFlightWillNotArrive'>
    readonly listTenantIds: (now: Date) => Promise<readonly string[]>
    readonly now?: () => Date
  },
): Promise<void> {
  const now = options.now ?? (() => new Date())
  const memory = createFlightStatusMemory()
  await queue.schedule(FLIGHT_LANDING_TICK, `*/${FLIGHT_ASK_EVERY_MINUTES} * * * *`, {})
  await queue.workScheduled(FLIGHT_LANDING_TICK, async (_job, publish) => {
    const askedAt = now()
    const tenantIds = await options.listTenantIds(askedAt)
    // Nothing due: no request. The due list already leaves out a pickup
    // more than 6 hours past. It still does not know which codes are covered.
    if (tenantIds.length === 0)
      return
    // Outside every tenant transaction, and before the jobs are published,
    // so a slow page never holds a database transaction open. Every job of
    // this cycle reads this one result.
    const cycle = await fetchFlightStatusCycle(options.status, askedAt)
    memory.remember(cycle)
    for (const tenantId of tenantIds)
      await publish(tenantId, FLIGHT_LANDING_ASK, { askedAt: askedAt.toISOString() })
  })
  await queue.work(FLIGHT_LANDING_ASK, async (job, scope) => {
    const asked = askedAtSchema.parse(job.data)
    const at = new Date(asked.askedAt)
    const cycle = memory.read(at)
    if (cycle === null) {
      // A restart or a delay dropped this cycle. Not a fault of the page:
      // no error-tracker event, no write, no notice.
      options.log.info({ outcome: 'status-missing' }, 'flight landing ask')
      return
    }
    await refreshFlightLandings({
      transaction: scope.transaction,
      cycle,
      coveredAirports: options.status.coveredAirports,
      notices: options.notices,
      log: options.log,
    })
  })
}

/**
 * Schedule the ask and run it on the one pg-boss behind `createPgBossJobQueue`.
 * Test always gets the fake adapter. Outside test, `none` covers no airport
 * and `arrivals-page` reads the public page.
 */
export async function startFlightLandingWorker(env: AppEnv = loadAppEnv(), log: Logger = getLogger()): Promise<void> {
  if (started)
    return
  started = true
  const queue = await createPgBossJobQueue(env)
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL })
  await registerFlightLanding(queue, {
    log,
    status: flightStatusForApp(env),
    notices: mailerForApp(env),
    async listTenantIds(now) {
      const listed = await pool.query(
        'select tenant_id from app.tenants_due_flight_landing($1)',
        [now],
      )
      return z.array(z.object({ tenant_id: z.uuid() })).parse(listed.rows).map(row => row.tenant_id)
    },
  })
}
