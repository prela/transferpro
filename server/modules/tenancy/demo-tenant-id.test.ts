import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { DEMO_TENANT_ID } from './index'
import { buildDemoPicture } from './infrastructure/demo-seed-picture'

/**
 * The id the demo seed has always written for the fictional Tenant.
 * `demoId(1)` with the picture's prefix, checked here as a literal so the
 * assertion does not recompute it. The seed inserts `picture.tenantId`
 * as the organization id.
 */
const SEEDED_DEMO_TENANT_ID = 'd2170000-0000-4000-8000-000000000001'

/**
 * The public entry names that id, and the picture the seed writes uses it
 * (ADR-0066). No behaviour change: the organization row stays this id.
 */
it('exports the id the demo seed writes for the demo Tenant', () => {
  expect(DEMO_TENANT_ID).toBe(SEEDED_DEMO_TENANT_ID)
  expect(buildDemoPicture(new Date('2026-10-22T10:00:00.000Z')).tenantId).toBe(SEEDED_DEMO_TENANT_ID)
})

/**
 * The import's preflight loads this entry with no app environment.
 * A socket during that load would be a connection the entry must not open.
 */
it('loads the public entry with an empty environment and opens no connection', () => {
  const ran = spawnSync(process.execPath, [
    '--import',
    './scripts/register-ts.mjs',
    '--input-type=module',
    '--eval',
    [
      'import net from "node:net"',
      'import tls from "node:tls"',
      'let opened = false',
      'function refuse() {',
      '  opened = true',
      '  throw new Error("A connection was opened.")',
      '}',
      'net.Socket.prototype.connect = refuse',
      'net.connect = refuse',
      'net.createConnection = refuse',
      'tls.connect = refuse',
      'const tenancy = await import("./server/modules/tenancy/index.ts")',
      'if (opened)',
      '  throw new Error("A connection was opened.")',
      `if (tenancy.DEMO_TENANT_ID !== ${JSON.stringify(SEEDED_DEMO_TENANT_ID)})`,
      '  throw new Error("The public entry did not export the demo Tenant id.")',
      'console.log(tenancy.DEMO_TENANT_ID)',
    ].join('\n'),
  ], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
  })

  expect(ran.stderr).toBe('')
  expect(ran.status).toBe(0)
  expect(ran.stdout).toBe(`${SEEDED_DEMO_TENANT_ID}\n`)
})
