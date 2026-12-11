import { z } from 'zod'
import { DemoTenantIdError } from './operator-error'

/**
 * The id exported by the tenancy module (ADR-0066). Loaded by a variable
 * specifier so this folder's typecheck does not compile the server.
 * The value is checked here. A wrong export is a fixed sentence, not the
 * thrown text, which can name a path.
 */
const TENANCY_ENTRY: string = '../../server/modules/tenancy/index.ts'

const demoTenantModule = z.object({
  DEMO_TENANT_ID: z.uuid(),
})

let cached: string | undefined

export async function readDemoTenantId(): Promise<string> {
  if (cached !== undefined)
    return cached
  let loaded: unknown
  try {
    loaded = await import(TENANCY_ENTRY)
  }
  catch {
    throw new DemoTenantIdError()
  }
  const parsed = demoTenantModule.safeParse(loaded)
  if (!parsed.success)
    throw new DemoTenantIdError()
  cached = parsed.data.DEMO_TENANT_ID
  return cached
}
