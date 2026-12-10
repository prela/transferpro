import type { LegacyImportArgs } from './args'
import type { LegacyImportPorts } from './ports'
import type { ReportLine } from './report'

/**
 * One mode of the command. `built` stays false until that mode's ticket
 * replaces the module. The runner then prints the report itself, so a
 * later mode does not edit the runner to be heard.
 */
export interface ModeInput {
  readonly args: LegacyImportArgs
  readonly ports: LegacyImportPorts
}

export interface ModeResult {
  readonly built: boolean
  readonly report: readonly ReportLine[]
}

export type LegacyImportMode = (input: ModeInput) => Promise<ModeResult>
