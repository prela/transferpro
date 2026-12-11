import { expect, it } from 'vitest'
import { runOperatorCommand } from './operator-command'

/**
 * The operator command without an archive. Opening the archive is the
 * slow GnuPG job. These runs prove the modes that are not wired yet, and
 * a check that has not been given a tenant, still behave as before.
 */

it('does not open an archive for invent, or for a check that has no tenant', async () => {
  expect(await runOperatorCommand(['invent'])).toEqual({
    exitCode: 1,
    message: 'not built yet',
    report: [],
  })
  await expect(runOperatorCommand(['check'])).rejects.toThrow('Check needs a tenant id and a server.')
})
