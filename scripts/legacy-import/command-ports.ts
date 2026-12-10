import type { LegacyImportPorts } from './ports'

/**
 * The real adapters are not in this ticket. Calling one is a bug: a mode
 * that is not built yet must return before it touches a port, and a later
 * ticket replaces the adapter it owns.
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

function notBuiltReport(): never {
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
      promptPassphrase: notBuilt,
      promptPassphraseAgain: notBuilt,
      confirm: notBuilt,
      printReport: notBuiltReport,
    },
  }
}
