import type { LegacyImportMode } from '../mode'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import {
  archiveFileName,
  leftoverWorkDirectory,
  leftoverWorkDirectoryStop,
  passphraseRejectedStop,
  withArchive,
} from '../archive'
import { archiveMessages, LegacyImportArchiveError } from '../archive-error'
import { LegacyImportArgsError } from '../args'

/**
 * Encrypt a named file into the archive and verify it (ADR-0067).
 * The original is opened only for reading. The operator deletes it by hand.
 * When the archive does not exist yet, the passphrase is asked twice and
 * nothing is written unless the two answers match.
 */
export const runAdd: LegacyImportMode = async ({ args, ports }) => {
  if (args.archive === undefined || args.file === undefined)
    throw new LegacyImportArgsError('Add needs an archive and a file.')
  // A leftover can be newer than the archive. Add must not open it, or the
  // close at the end of this run would replace the archive with a mix.
  if (leftoverWorkDirectory())
    return { built: true, report: [leftoverWorkDirectoryStop()] }

  const name = archiveFileName(args.file)
  if (name === null)
    throw new LegacyImportArgsError('The file path is not valid.')
  let original: Uint8Array
  try {
    const info = await stat(args.file)
    if (!info.isFile())
      throw new LegacyImportArchiveError(archiveMessages.fileInvalid)
    original = await readFile(args.file)
  }
  catch (error) {
    if (error instanceof LegacyImportArchiveError)
      throw error
    throw new LegacyImportArchiveError(archiveMessages.fileInvalid)
  }

  const creating = !existsSync(args.archive)
  const passphrase = await ports.terminal.promptPassphrase()
  if (passphrase.length === 0)
    return { built: true, report: [passphraseRejectedStop()] }
  if (creating) {
    const again = await ports.terminal.promptPassphraseAgain()
    if (again !== passphrase)
      return { built: true, report: [passphraseRejectedStop()] }
  }

  const opened = await withArchive({
    archivePath: args.archive,
    passphrase,
    recordDirectory: args.recordDirectory,
    create: creating,
    body: async (store) => {
      await store.addFile(name, original)
    },
  })
  if (!opened.ok)
    return { built: true, report: [opened.line] }
  return { built: true, report: [], notice: 'plain-original-remains' }
}
