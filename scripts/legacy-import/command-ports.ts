import type { LegacyImportArgs } from './args'
import type { LegacyImportPorts } from './ports'
import { createHttpTransport } from './http-transport'
import { createTerminal } from './terminal'

/**
 * Transport and terminal are the real adapters. List, check, and import
 * receive the archive's staging store from the operator command, which
 * opens it for the run and closes it afterwards. This function still
 * refuses the store, so a caller that skips the operator command cannot
 * touch the archive by accident. The terminal serves sign-in and the
 * archive passphrase.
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

export function commandPorts(args?: LegacyImportArgs): LegacyImportPorts {
  const transport = args?.server !== undefined && args.tenantId !== undefined
    ? createHttpTransport({ server: args.server, tenantId: args.tenantId })
    : { send: notBuilt }
  return {
    transport,
    exportSource: { read: notBuilt },
    staging: {
      readPart1: notBuilt,
      writePart1: notBuilt,
      readPart2: notBuilt,
      writePart2: notBuilt,
    },
    terminal: createTerminal(),
  }
}
