import type { ReportLine } from './report'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { isInsideCheckout, LegacyImportArgsError } from './args'
import { promptForPassphrase } from './passphrase-prompt'

/**
 * The part of the terminal this ticket owns: the archive passphrase and
 * the report file beside part 1. Email, password, and the confirmation
 * stay unbuilt until the sign-in ticket.
 *
 * The report file holds the same lines as the screen. A line has no free
 * text, so the file cannot grow a name or an address.
 */
export const REPORT_FILE_NAME = 'report.json'

export function promptPassphrase(): Promise<string> {
  return promptForPassphrase('Passphrase: ')
}

export function promptPassphraseAgain(): Promise<string> {
  return promptForPassphrase('Passphrase again: ')
}

export function printReport(report: {
  readonly lines: readonly ReportLine[]
  readonly recordDirectory: string | undefined
}): void {
  if (report.recordDirectory !== undefined)
    writeReportFile(report.recordDirectory, report.lines)
  for (const line of report.lines)
    process.stdout.write(`${JSON.stringify(line)}\n`)
}

function writeReportFile(directory: string, lines: readonly ReportLine[]): void {
  if (isInsideCheckout(directory))
    throw new LegacyImportArgsError('The record directory must be outside the checkout.')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const target = join(directory, REPORT_FILE_NAME)
  writeFileSync(target, `${JSON.stringify(lines, null, 2)}\n`, { mode: 0o600 })
  chmodSync(target, 0o600)
}
