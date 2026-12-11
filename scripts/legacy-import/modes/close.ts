import type { LegacyImportMode } from '../mode'
import {
  closeLeftoverWorkDirectory,
  leftoverWorkDirectory,
  passphraseRejectedStop,
} from '../archive'
import { LegacyImportArgsError } from '../args'

/**
 * Finish a work directory left over from a broken run (ADR-0067).
 * This is the only command that may remove that directory. It encrypts
 * what is in it and checks the new archive before it replaces the old one.
 */
export const runClose: LegacyImportMode = async ({ args, ports }) => {
  if (args.archive === undefined)
    throw new LegacyImportArgsError('Close needs an archive.')
  if (!leftoverWorkDirectory())
    return { built: true, report: [], notice: 'no-work-directory' }

  const passphrase = await ports.terminal.promptPassphrase()
  if (passphrase.length === 0)
    return { built: true, report: [passphraseRejectedStop()] }

  const closed = await closeLeftoverWorkDirectory({
    archivePath: args.archive,
    passphrase,
  })
  if (!closed.ok)
    return { built: true, report: [closed.line] }
  return { built: true, report: [] }
}
