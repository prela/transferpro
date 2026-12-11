import type { LegacyImportArgs } from './args'
import type { LegacyImportPorts, StagingStore } from './ports'
import type { LegacyImportRun } from './run'
import {
  leftoverWorkDirectory,
  leftoverWorkDirectoryStop,
  passphraseRejectedStop,
  withArchive,
} from './archive'
import { parseLegacyImportArgs } from './args'
import { commandPorts } from './command-ports'
import { exportShapeStop } from './report'
import { finishMode, runLegacyImport } from './run'
import { readSpreadsheetExport } from './spreadsheet-export'

/**
 * The operator entry. List, check, and import open the real archive and
 * use it as the staging store for that run. The archive is closed when
 * the mode returns, when it throws, and on an interrupt. Add and close
 * open the archive themselves. Invent is a later ticket.
 *
 * The passphrase is the prompt, never an argument. An empty answer is a
 * rejected passphrase and the archive is not opened.
 */

const archiveModes = new Set<LegacyImportArgs['mode']>(['list', 'check', 'import'])

export async function runOperatorCommand(
  argv: readonly string[],
  overrides: Partial<LegacyImportPorts> = {},
): Promise<LegacyImportRun> {
  const args = parsedArgs(argv)
  const ports: LegacyImportPorts = { ...commandPorts(args), ...overrides }
  if (args !== undefined && archiveModes.has(args.mode) && args.archive !== undefined)
    return runInsideArchive(argv, args, ports)
  return runLegacyImport(argv, ports)
}

function parsedArgs(argv: readonly string[]): LegacyImportArgs | undefined {
  try {
    return parseLegacyImportArgs(argv)
  }
  catch {
    return undefined
  }
}

async function runInsideArchive(
  argv: readonly string[],
  args: LegacyImportArgs,
  ports: LegacyImportPorts,
): Promise<LegacyImportRun> {
  const archive = args.archive
  if (archive === undefined)
    return runLegacyImport(argv, ports)
  // A leftover can be newer than the archive. Do not open it, and do not
  // ask for the passphrase when the run is already going to stop.
  if (leftoverWorkDirectory())
    return finishMode({ built: true, report: [leftoverWorkDirectoryStop()] }, args.recordDirectory, ports)

  const passphrase = await ports.terminal.promptPassphrase()
  if (passphrase.length === 0)
    return finishMode({ built: true, report: [passphraseRejectedStop()] }, args.recordDirectory, ports)

  const opened = await withArchive({
    archivePath: archive,
    passphrase,
    ...(args.recordDirectory === undefined ? {} : { recordDirectory: args.recordDirectory }),
    body: async (store) => {
      return runLegacyImport(argv, {
        ...ports,
        staging: store,
        exportSource: exportFromArchive(store),
      })
    },
  })
  if (!opened.ok)
    return finishMode({ built: true, report: [opened.line] }, args.recordDirectory, ports)
  return opened.value
}

/**
 * List reads the export through its port. The bytes are the archive's
 * copy, so the plain file is not opened again here.
 */
function exportFromArchive(store: StagingStore): LegacyImportPorts['exportSource'] {
  return {
    async read() {
      const part2 = await store.readPart2()
      if (part2.exportBytes === null || part2.exportBytes.byteLength === 0)
        return { ok: false, lines: [exportShapeStop({ fault: 'missing' })] }
      return readSpreadsheetExport(part2.exportBytes)
    },
  }
}
