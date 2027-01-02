import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { bundledMigrationCount } from './bundled-migrations'

/**
 * The count the readiness check uses is the journal this build shipped,
 * not a number typed beside the check. The journal on disk is the
 * independent source: a mismatch means the embed drifted.
 */
it('counts the entries in the migration journal', () => {
  const journal = JSON.parse(
    readFileSync(join(process.cwd(), 'db/migrations/meta/_journal.json'), 'utf8'),
  ) as { entries: unknown[] }

  expect(bundledMigrationCount).toBe(journal.entries.length)
  expect(bundledMigrationCount).toBeGreaterThan(0)
})
