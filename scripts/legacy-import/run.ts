import type { ModeResult, OperatorNotice } from './mode'
import type { LegacyImportPorts } from './ports'
import type { ReportLine } from './report'
import { parseLegacyImportArgs } from './args'
import { legacyImportModes } from './registry'

export interface LegacyImportRun {
  readonly exitCode: number
  /**
   * Fixed text for the operator. Empty when the mode ran.
   * Never an argument value.
   */
  readonly message: string
  readonly report: readonly ReportLine[]
}

/**
 * Run one mode through the ports. A mode that is not built yet stops
 * before it touches a port. The sentence is fixed, so a secret on the
 * command line cannot leak through it.
 */
export async function runLegacyImport(argv: readonly string[], ports: LegacyImportPorts): Promise<LegacyImportRun> {
  const args = parseLegacyImportArgs(argv)
  const result = await legacyImportModes[args.mode]({ args, ports })
  return finishMode(result, args.recordDirectory, ports)
}

/**
 * A mode that is not built yet stops before the report is printed.
 * A built mode prints the lines to the screen and names the record
 * directory the file belongs in. A stop exits 1.
 */
export function finishMode(
  result: ModeResult,
  recordDirectory: string | undefined,
  ports: LegacyImportPorts,
): LegacyImportRun {
  if (!result.built)
    return { exitCode: 1, message: 'not built yet', report: result.report }
  ports.terminal.printReport({ lines: result.report, recordDirectory })
  const stopped = result.report.some(line => line.class === 'stop')
  return {
    exitCode: stopped ? 1 : 0,
    message: result.notice === undefined ? '' : operatorNotice(result.notice),
    report: result.report,
  }
}

/**
 * Fixed sentences. A path or a value from the export is not an argument,
 * so it cannot be printed here.
 */
function operatorNotice(notice: OperatorNotice): string {
  if (notice === 'plain-original-remains')
    return 'The plain original is still there.'
  return 'There is no work directory to close.'
}
