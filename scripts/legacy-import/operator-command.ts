import type { LegacyImportArgs } from './args'
import type { LegacyExport } from './export-model'
import type { LegacyImportPorts, StagingStore } from './ports'
import type { LegacyImportRun } from './run'
import { existsSync } from 'node:fs'
import { readAirportConfig } from './airport-config'
import {
  leftoverWorkDirectory,
  leftoverWorkDirectoryStop,
  passphraseRejectedStop,
  withArchive,
} from './archive'
import { LegacyImportArgsError, parseLegacyImportArgs } from './args'
import { commandPorts } from './command-ports'
import { readStoredExport } from './csv-export'
import { inventLegacyExport } from './invent-export'
import { exportShapeStop } from './report'
import { finishMode, runLegacyImport } from './run'

/**
 * The operator entry. List, check, and import open one archive and use it
 * as the staging store for that run. The archive is closed when the mode
 * returns, when it throws, and on an interrupt. Add and close open the
 * archive themselves.
 *
 * Invent reads the real archive and writes the rehearsal's own set. The
 * real archive is closed before the rehearsal set is opened, and a read
 * that wrote nothing does not replace it. Invent sends no request and
 * does not sign in. The passphrase is the prompt, never an argument. An
 * empty answer is a rejected passphrase and the archive is not opened.
 */

const archiveModes = new Set<LegacyImportArgs['mode']>(['list', 'check', 'import'])

export async function runOperatorCommand(
  argv: readonly string[],
  overrides: Partial<LegacyImportPorts> = {},
): Promise<LegacyImportRun> {
  const args = parsedArgs(argv)
  const ports: LegacyImportPorts = { ...commandPorts(args), ...overrides }
  if (args !== undefined && args.mode === 'invent')
    return runInventOperator(argv, args, ports)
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

  // List is the mode that applies the spellings. Fail before the passphrase
  // so a bad file is not answered with a prompt.
  if (args.mode === 'list')
    readAirportConfig(args.airports)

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
      return readStoredExport(part2.exportBytes)
    },
  }
}

/**
 * Read the real archive, then open the rehearsal set and let invent write
 * there. The real file is already closed. A shape fault or a matched
 * value returns before the rehearsal passphrase is asked, so a failed
 * invent does not create the rehearsal archive.
 */
async function runInventOperator(
  argv: readonly string[],
  args: LegacyImportArgs,
  ports: LegacyImportPorts,
): Promise<LegacyImportRun> {
  const archive = args.archive
  const rehearsal = args.rehearsalArchive
  if (archive === undefined || rehearsal === undefined)
    throw new LegacyImportArgsError('Invent needs an archive and a rehearsal archive.')
  if (leftoverWorkDirectory())
    return finishMode({ built: true, report: [leftoverWorkDirectoryStop()] }, args.recordDirectory, ports)

  const airports = readAirportConfig(args.airports)

  const realPassphrase = await ports.terminal.promptPassphrase()
  if (realPassphrase.length === 0)
    return finishMode({ built: true, report: [passphraseRejectedStop()] }, args.recordDirectory, ports)

  const opened = await withArchive({
    archivePath: archive,
    passphrase: realPassphrase,
    body: async (store) => {
      const part2 = await store.readPart2()
      return part2.exportBytes
    },
  })
  if (!opened.ok)
    return finishMode({ built: true, report: [opened.line] }, args.recordDirectory, ports)
  if (opened.value === null || opened.value.byteLength === 0)
    return finishMode({ built: true, report: [exportShapeStop({ fault: 'missing' })] }, args.recordDirectory, ports)

  const parsed = await readStoredExport(opened.value)
  if (!parsed.ok)
    return finishMode({ built: true, report: parsed.lines }, args.recordDirectory, ports)
  const invented = inventLegacyExport(parsed.export, airports)
  if (!invented.ok)
    return finishMode({ built: true, report: invented.lines }, args.recordDirectory, ports)

  const creating = !existsSync(rehearsal)
  const rehearsalPassphrase = await ports.terminal.promptPassphrase()
  if (rehearsalPassphrase.length === 0)
    return finishMode({ built: true, report: [passphraseRejectedStop()] }, args.recordDirectory, ports)
  if (creating) {
    const again = await ports.terminal.promptPassphraseAgain()
    if (again !== rehearsalPassphrase)
      return finishMode({ built: true, report: [passphraseRejectedStop()] }, args.recordDirectory, ports)
  }

  const written = await withArchive({
    archivePath: rehearsal,
    passphrase: rehearsalPassphrase,
    create: creating,
    ...(args.recordDirectory === undefined ? {} : { recordDirectory: args.recordDirectory }),
    body: async (store) => {
      return runLegacyImport(argv, inventPorts(ports, parsed.export, store))
    },
  })
  if (!written.ok)
    return finishMode({ built: true, report: [written.line] }, args.recordDirectory, ports)
  return written.value
}

/**
 * The mode runs against the rehearsal store only. Sign-in and a request
 * throw, so a mistake cannot leave this process.
 */
function inventPorts(
  ports: LegacyImportPorts,
  source: LegacyExport,
  staging: StagingStore,
): LegacyImportPorts {
  return {
    ...ports,
    staging,
    exportSource: {
      async read() {
        return { ok: true, export: source }
      },
    },
    transport: {
      async send() {
        throw new LegacyImportArgsError('Invent sends no request.')
      },
    },
    terminal: {
      ...ports.terminal,
      async promptEmail() {
        throw new LegacyImportArgsError('Invent does not sign in.')
      },
      async promptPassword() {
        throw new LegacyImportArgsError('Invent does not sign in.')
      },
      async confirm() {
        throw new LegacyImportArgsError('Invent does not sign in.')
      },
    },
  }
}
