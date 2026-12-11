import type { LegacyImportArgs } from './args'
import type { LegacyImportPorts } from './ports'
import { createHttpTransport } from './http-transport'
import { createTerminal } from './terminal'

/**
 * Transport and terminal are the real adapters. The export source and the
 * staging store stay closed until their tickets. A mode that is not built
 * yet returns before it touches a port. The terminal serves sign-in and
 * the archive passphrase.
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
