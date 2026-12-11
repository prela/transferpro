import process from 'node:process'
import { LegacyImportArchiveError } from './archive-error'
import { LegacyImportArgsError, parseLegacyImportArgs } from './args'
import { commandPorts } from './command-ports'
import { HttpTransportError } from './http-transport'
import { CheckConfigError, DemoTenantIdError, LegacyImportInterrupted, OperatorPromptError } from './operator-error'
import { runLegacyImport } from './run'

/**
 * Operator command for the one-time legacy import (ADR-0066, ADR-0067).
 *
 * The package.json entry loads no env file. This process must not see the
 * app's database URLs. The password and the passphrase are prompts inside
 * a mode, never arguments and never read here.
 *
 * umask 077 is the archive rule: a file created during the run is already
 * private if the process is killed before an explicit chmod.
 *
 * A thrown message is printed only when it is one of the fixed sentences.
 * Any other error stays the generic line, so a response body cannot leak.
 */
process.umask(0o077)

const argv = process.argv.slice(2)

runLegacyImport(argv, commandPorts(parsedArgs(argv))).then((result) => {
  if (result.message.length > 0)
    process.stderr.write(`${result.message}\n`)
  process.exitCode = result.exitCode
}).catch((error: unknown) => {
  process.stderr.write(`${operatorMessage(error)}\n`)
  process.exitCode = 1
})

function parsedArgs(argv: readonly string[]) {
  try {
    return parseLegacyImportArgs(argv)
  }
  catch {
    return undefined
  }
}

function operatorMessage(error: unknown): string {
  if (error instanceof LegacyImportArgsError
    || error instanceof LegacyImportArchiveError
    || error instanceof CheckConfigError
    || error instanceof OperatorPromptError
    || error instanceof LegacyImportInterrupted
    || error instanceof DemoTenantIdError
    || error instanceof HttpTransportError) {
    return error.message
  }
  return 'The legacy import could not run.'
}
