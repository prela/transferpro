import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import { runOperatorCommand } from './operator-command'
import { legacyImportWorkDirectory } from './work-directory'

/**
 * The operator command without an archive. Opening the archive is the
 * slow GnuPG job. These runs prove the modes that are not wired yet, and
 * a check that has not been given a tenant, still behave as before.
 */

it('does not open an archive for invent without its two paths, or for a check that has no tenant', async () => {
  await expect(runOperatorCommand(['invent'])).rejects.toThrow('Invent needs an archive and a rehearsal archive.')
  expect(existsSync(legacyImportWorkDirectory())).toBe(false)
  await expect(runOperatorCommand(['check'])).rejects.toThrow('Check needs a tenant id and a server.')
})
