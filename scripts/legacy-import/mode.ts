import type { LegacyImportArgs } from './args'
import type { LegacyImportPorts, TransportRequest } from './ports'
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

/**
 * A fixed sentence for the operator. It never carries a path or a value
 * from the export. `plain-original-remains` is add's proof that it did
 * not delete the file. `no-work-directory` is close when there is nothing
 * left over to finish.
 */
export type OperatorNotice = 'plain-original-remains' | 'no-work-directory'

export interface ModeResult {
  readonly built: boolean
  readonly report: readonly ReportLine[]
  readonly notice?: OperatorNotice
  /**
   * The creates check would send, in order. Empty when the report has a
   * stop, so a later import cannot write a plan that did not pass. Absent
   * when the run stopped before the plan. A name lives on a body here and
   * is not copied onto a report line.
   */
  readonly plannedWrites?: readonly TransportRequest[]
}

export type LegacyImportMode = (input: ModeInput) => Promise<ModeResult>
