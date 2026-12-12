import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { fakeTerminal } from './fakes'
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

it('rejects an airports file before asking for a passphrase', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-642-'))
  const file = join(directory, 'airports.json')
  const secret = 'West Strip Secret'
  writeFileSync(file, JSON.stringify({ iata: 'NO', spellings: [secret] }))
  const terminal = fakeTerminal({})
  const argv = [
    'invent',
    '--archive',
    join(directory, 'real.gpg'),
    '--rehearsal-archive',
    join(directory, 'rehearsal.gpg'),
    '--airports',
    file,
  ]
  await expect(runOperatorCommand(argv, { terminal: terminal.terminal })).rejects.toThrow('The airports file is not valid.')
  expect(terminal.prompts).toEqual([])
  try {
    await runOperatorCommand(argv, { terminal: terminal.terminal })
    expect.fail('the airports file was accepted')
  }
  catch (error) {
    expect((error as Error).message).not.toContain(secret)
  }

  const listed = fakeTerminal({})
  await expect(runOperatorCommand([
    'list',
    '--archive',
    join(directory, 'staging.gpg'),
    '--airports',
    file,
  ], { terminal: listed.terminal })).rejects.toThrow('The airports file is not valid.')
  expect(listed.prompts).toEqual([])
})
