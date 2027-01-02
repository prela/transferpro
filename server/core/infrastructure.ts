import type { DrizzleTransactionLike } from 'pg-boss'
import type { AppEnv, JobHandlerScope, JobQueue, QueuedJob, TenantContext, TenantTransaction } from './index'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { fromDrizzle, PgBoss } from 'pg-boss'
import { z } from 'zod'
import { assertJobPayload } from './job-payloads'
import { acceptRequestId, currentRequestId, runWithRequestId, runWithTenantId } from './logger'

/**
 * Raw id, for the job path only. The envelope was stamped at enqueue.
 * Application code uses `openTenantSession`, which takes a `TenantContext`.
 */
async function openTenantSessionById<T>(
  transaction: TenantTransaction,
  tenantId: string,
  run: () => Promise<T>,
): Promise<T> {
  const id = z.uuid().parse(tenantId)
  // Third argument true: the setting dies with this transaction.
  await transaction.execute(sql`select set_config('app.tenant_id', ${id}, true)`)
  return runWithTenantId(id, run)
}

/**
 * ADR-0011 tenant session. Callers pass the context the kernel minted.
 * The log scope dies with `run`.
 */
export async function openTenantSession<T>(
  transaction: TenantTransaction,
  context: TenantContext,
  run: () => Promise<T>,
): Promise<T> {
  return openTenantSessionById(transaction, context.tenantId, run)
}

/**
 * What `send` stores. The tenant is outside the caller's payload so a
 * field named tenantId in `data` cannot choose the session.
 */
const envelopeSchema = z.object({
  tenantId: z.uuid(),
  // Absent on jobs enqueued outside a request. Never invented on read.
  requestId: z.string().optional(),
  data: z.unknown(),
})

/**
 * pg-boss on the queue role, reached through the JobQueue port.
 * Schema `pgboss` is created by the migration and owned by transferpro_queue.
 * `createSchema` stays off: transferpro_queue has no CREATE on the database.
 * The migration already created schema pgboss and the app role's grants.
 * No queue is registered here.
 * Callers name a queue when they enqueue.
 */
export async function createPgBossJobQueue(env: AppEnv): Promise<JobQueue> {
  const appPool = new pg.Pool({ connectionString: env.DATABASE_URL })
  const appDb = drizzle(appPool)
  const boss = new PgBoss({
    connectionString: env.QUEUE_DATABASE_URL,
    schema: 'pgboss',
    createSchema: false,
    application_name: 'transferpro-queue',
  })

  // An unhandled 'error' event would crash the process.
  let bossError: Error | undefined
  boss.on('error', (error) => {
    bossError = error
  })
  await boss.start()

  const ensured = new Set<string>()

  function raiseIfBossFailed() {
    if (bossError)
      throw bossError
  }

  // Queue rows are definitions, not jobs. They commit on the queue role
  // even when the caller's transaction later rolls the job back.
  async function ensureQueue(name: string) {
    if (ensured.has(name))
      return
    await boss.createQueue(name)
    ensured.add(name)
  }

  /**
   * The request id is not part of the caller's payload. It is whatever
   * request is open now, so the worker can put it back on the log line.
   * A caller outside a request stores none, and this does not invent one.
   */
  async function send(
    context: TenantContext,
    transaction: Parameters<typeof asDrizzle>[0],
    name: string,
    data: unknown,
    options?: { readonly startAfter?: Date },
  ) {
    raiseIfBossFailed()
    // ADR-0035. Before ensureQueue and send, so a refusal inserts nothing:
    // no queue row, no job. Publish from a tick uses this same path.
    assertJobPayload(name, data)
    const tenantId = z.uuid().parse(context.tenantId)
    await ensureQueue(name)
    const requestId = currentRequestId()
    const stored = requestId === undefined
      ? { tenantId, data }
      : { tenantId, requestId, data }
    // fromDrizzle runs the insert on the caller's transaction, so a
    // rollback drops the job together with the rest of that unit of work.
    const id = await boss.send(name, stored, {
      db: fromDrizzle(asDrizzle(transaction), sql),
      // Absent means "due now". A Date is the instant the worker may take the job.
      ...(options?.startAfter === undefined ? {} : { startAfter: options.startAfter }),
    })
    if (!id)
      throw new Error(`pg-boss did not accept a job on ${name}`)
  }

  /**
   * Request scope first, then the tenant session, so the handler keeps
   * the restored request id. An unsafe or missing id is left unset.
   * `complete` is only for `handleNext`: `work` lets pg-boss settle the job.
   */
  async function deliver(
    transaction: Parameters<typeof asDrizzle>[0],
    job: { id: string, name: string, data: unknown },
    handle: (job: QueuedJob, scope: JobHandlerScope) => Promise<void>,
    complete: boolean,
  ) {
    const envelope = envelopeSchema.parse(job.data)
    const queued: QueuedJob = {
      id: job.id,
      name: job.name,
      tenantId: envelope.tenantId,
      data: envelope.data,
    }
    const scope: JobHandlerScope = { transaction }
    const handleJob = async () => {
      await openTenantSessionById(transaction, envelope.tenantId, async () => {
        await handle(queued, scope)
        if (complete)
          await boss.complete(job.name, job.id, null, { db: fromDrizzle(asDrizzle(transaction), sql) })
      })
    }
    const requestId = acceptRequestId(envelope.requestId)
    if (requestId === undefined)
      await handleJob()
    else
      await runWithRequestId(requestId, handleJob)
    return queued
  }

  return {
    async enqueue(context, transaction, name, data, options) {
      await send(context, transaction, name, data, options)
    },

    async handleNext(name, handle) {
      raiseIfBossFailed()
      await ensureQueue(name)
      // Fetch, the tenant session, the handler, and completion share one
      // app-role transaction. The queue role has no grant on schema app,
      // so the session cannot be opened on the queue connection.
      return appDb.transaction(async (transaction) => {
        const db = fromDrizzle(transaction, sql)
        const [job] = await boss.fetch(name, { batchSize: 1, db })
        if (!job)
          return null
        return deliver(transaction, job, handle, true)
      })
    },

    async schedule(name, cron, data) {
      raiseIfBossFailed()
      // Same refusal as send, before the schedule row is written.
      assertJobPayload(name, data)
      await ensureQueue(name)
      // `{ data }` only. A schedule is not a tenant and not a request.
      await boss.schedule(name, cron, { data })
    },

    async workScheduled(name, handle) {
      raiseIfBossFailed()
      await ensureQueue(name)
      const scheduled = z.object({ data: z.unknown() })
      await boss.work(name, async (jobs) => {
        for (const job of jobs) {
          const payload = scheduled.parse(job.data)
          await handle(
            { id: job.id, name: job.name, data: payload.data },
            async (tenantId, jobName, jobData) => {
              await appDb.transaction(async (transaction) => {
                await send({ tenantId }, transaction, jobName, jobData)
              })
            },
          )
        }
      })
    },

    async work(name, handle) {
      raiseIfBossFailed()
      await ensureQueue(name)
      await boss.work(name, async (jobs) => {
        for (const job of jobs) {
          await appDb.transaction(async (transaction) => {
            await deliver(transaction, job, handle, false)
          })
        }
      })
    },

    async workInSteps(name, handle) {
      raiseIfBossFailed()
      await ensureQueue(name)
      await boss.work(name, async (jobs) => {
        for (const job of jobs) {
          const envelope = envelopeSchema.parse(job.data)
          const queued: QueuedJob = {
            id: job.id,
            name: job.name,
            tenantId: envelope.tenantId,
            data: envelope.data,
          }
          // Each step commits. The port call sits between steps.
          const step = async <T>(run: (transaction: TenantTransaction) => Promise<T>): Promise<T> => {
            return appDb.transaction(async (transaction) => {
              return openTenantSessionById(transaction, envelope.tenantId, () => run(transaction))
            })
          }
          const run = () => handle(queued, step)
          const requestId = acceptRequestId(envelope.requestId)
          if (requestId === undefined)
            await run()
          else
            await runWithRequestId(requestId, run)
        }
      })
    },

    async close() {
      await boss.stop({ graceful: false, close: true })
      await appPool.end()
    },
  }
}

function asDrizzle(transaction: TenantTransaction): DrizzleTransactionLike {
  return transaction as DrizzleTransactionLike
}

/**
 * One row of the catalog probe. Zod is the boundary: pg's row shape is not
 * trusted, and a missing row means the connection has no role to judge.
 */
const roleProbeSchema = z.object({
  role: z.string(),
  rolsuper: z.boolean(),
  rolbypassrls: z.boolean(),
  owns_app_table: z.boolean(),
})

/**
 * Boot refuses this connection when its role could skip tenant RLS or is
 * the migrator. Superuser and BYPASSRLS ignore policies. Owning a table in
 * schema `app` is the migrator's privilege, not a runtime role's.
 * The connection string is not included in the error: it carries a password.
 */
export async function assertRuntimeRole(connectionString: string): Promise<void> {
  const pool = new pg.Pool({ connectionString, max: 1 })
  try {
    const result = await pool.query(`
      select
        current_user as role,
        rolsuper,
        rolbypassrls,
        exists (
          select 1
          from pg_class as c
          join pg_namespace as n on n.oid = c.relnamespace
          where n.nspname = 'app'
            and c.relkind in ('r', 'p')
            and c.relowner = pg_roles.oid
        ) as owns_app_table
      from pg_roles
      where rolname = current_user
    `)
    const row = roleProbeSchema.parse(result.rows[0])
    const reasons: string[] = []
    if (row.rolsuper)
      reasons.push('is superuser')
    if (row.rolbypassrls)
      reasons.push('has BYPASSRLS')
    if (row.owns_app_table)
      reasons.push('owns a table in schema app')
    if (reasons.length > 0)
      throw new Error(`refusing to start: ${row.role} ${reasons.join(', ')}`)
  }
  finally {
    await pool.end()
  }
}

/**
 * The platform connection must be `transferpro_platform` and must not be
 * able to see schema `app`. The shared probe already rejects superuser,
 * BYPASSRLS, and owning an app table, so the owner role fails there.
 * A URL pointed at the auth role passes that probe and fails the name check.
 */
export async function assertPlatformRole(connectionString: string): Promise<void> {
  await assertRuntimeRole(connectionString)
  const pool = new pg.Pool({ connectionString, max: 1 })
  try {
    const result = await pool.query(`
      select
        current_user as role,
        has_schema_privilege(current_user, 'app', 'USAGE') as app_usage
    `)
    const row = z.object({
      role: z.string(),
      app_usage: z.boolean(),
    }).parse(result.rows[0])
    if (row.role !== 'transferpro_platform')
      throw new Error(`refusing to start: ${row.role} is not transferpro_platform`)
    if (row.app_usage)
      throw new Error('refusing to start: transferpro_platform has USAGE on schema app')
  }
  finally {
    await pool.end()
  }
}

/**
 * The runtime connections, in app, auth, queue, platform order.
 * The first over-privileged role stops boot; the migrator URL is not among them.
 */
export async function assertRuntimeRoles(env: AppEnv): Promise<void> {
  await assertRuntimeRole(env.DATABASE_URL)
  await assertRuntimeRole(env.AUTH_DATABASE_URL)
  await assertRuntimeRole(env.QUEUE_DATABASE_URL)
  await assertPlatformRole(env.PLATFORM_DATABASE_URL)
}

const appliedMigrationsSchema = z.object({
  n: z.number().int().nonnegative(),
})

/**
 * How many migrations the database has recorded. The app role is the only
 * runtime role with SELECT on that journal. The connection string stays
 * off the error: a failed read is a dead or unprivileged database, and
 * readiness maps that to 503.
 */
export async function countAppliedMigrations(connectionString: string): Promise<number> {
  const pool = new pg.Pool({ connectionString, max: 1 })
  try {
    const result = await pool.query(`
      select count(*)::int as n
      from drizzle.__drizzle_migrations
    `)
    return appliedMigrationsSchema.parse(result.rows[0]).n
  }
  finally {
    await pool.end()
  }
}
