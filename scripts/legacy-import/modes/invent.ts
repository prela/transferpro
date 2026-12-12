import type { LegacyImportMode } from '../mode'
import { readAirportConfig } from '../airport-config'
import { inventLegacyExport } from '../invent-export'

/**
 * Invent mode (ADR-0067). No sign-in and no request: the transport is
 * not used, and the terminal is not asked for an email or a password.
 * The export source is the real archive. The staging store is the
 * rehearsal's own set. A match with the source writes nothing.
 */
export const runInvent: LegacyImportMode = async ({ args, ports }) => {
  const airports = readAirportConfig(args.airports)
  const read = await ports.exportSource.read()
  if (!read.ok)
    return { built: true, report: read.lines }
  const invented = inventLegacyExport(read.export, airports)
  if (!invented.ok)
    return { built: true, report: invented.lines }
  const part2 = await ports.staging.readPart2()
  await ports.staging.writePart2({ ...part2, exportBytes: invented.pack })
  return { built: true, report: [] }
}
