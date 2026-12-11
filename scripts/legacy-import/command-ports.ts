import type { LegacyImportPorts } from './ports'
import { printReport, promptPassphrase, promptPassphraseAgain } from './terminal'

/**
 * Transport, the export reader, and the sign-in prompts stay unbuilt until
 * their tickets. The archive ticket owns the passphrase prompt and the
 * report file. List, check, and import open the archive through `withArchive`
 * when their ticket wires them; the staging port here is still that later wire.
 */
export class LegacyImportPortError extends Error {
  constructor() {
    super('This legacy-import port is not built yet.')
    this.name = 'LegacyImportPortError'
  }
}

/** A promise, so a caller that awaits the port gets the refusal. */
async function notBuilt(): Promise<never> {
  throw new LegacyImportPortError()
}

export function commandPorts(): LegacyImportPorts {
  return {
    transport: { send: notBuilt },
    exportSource: { read: notBuilt },
    staging: {
      readPart1: notBuilt,
      writePart1: notBuilt,
      readPart2: notBuilt,
      writePart2: notBuilt,
    },
    terminal: {
      promptEmail: notBuilt,
      promptPassword: notBuilt,
      promptPassphrase,
      promptPassphraseAgain,
      confirm: notBuilt,
      printReport,
    },
  }
}
