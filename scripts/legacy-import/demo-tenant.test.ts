import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'

/**
 * The id the tenancy module exports for the fictional demo Tenant.
 * Written here as a literal so this process does not import that module.
 * ADR-0066: the script reads that export and never opens a database.
 */
const DEMO_TENANT_ID = 'd2170000-0000-4000-8000-000000000001'

/**
 * The operator command loads no env file. The suites do, so a child with
 * only PATH is the run that would hit a missing DATABASE_URL, Better Auth
 * secret, or Resend key. `readDemoTenantId` turns any import failure into
 * a stop, which would hide that here.
 */
it('reads the demo Tenant id with no app environment', () => {
  const ran = spawnSync(process.execPath, [
    '--import',
    './scripts/register-ts.mjs',
    '--input-type=module',
    '--eval',
    [
      'const absent = ["DATABASE_URL", "AUTH_DATABASE_URL", "QUEUE_DATABASE_URL", "PLATFORM_DATABASE_URL", "DATABASE_MIGRATE_URL", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "RESEND_API_KEY", "NODE_ENV"]',
      'if (absent.some(name => process.env[name] !== undefined))',
      '  throw new Error("The child inherited an app environment.")',
      'const { readDemoTenantId } = await import("./scripts/legacy-import/demo-tenant.ts")',
      'const id = await readDemoTenantId()',
      'console.log(id)',
    ].join('\n'),
  ], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
  })

  expect(ran.stderr).toBe('')
  expect(ran.status).toBe(0)
  expect(ran.stdout).toBe(`${DEMO_TENANT_ID}\n`)
  // A second Node process. Twenty seconds matches the other operator-script spawns.
}, 20_000)
