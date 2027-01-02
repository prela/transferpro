import { defineEventHandler } from 'h3'
import { assertReady } from '../core/index'

/**
 * Coolify's container health check calls this. No session: the probe is
 * the process, not a Tenant. `assertReady` opens the runtime roles and
 * refuses a dead database, an over-privileged role, or a database that
 * has applied fewer migrations than this build ships. The body is one
 * word. Role names, connection strings, and table names stay off it.
 */
export default defineEventHandler(async () => {
  await assertReady()
  return { status: 'ok' }
})
