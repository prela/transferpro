import process from 'node:process'
import { LegacyImportArgsError } from './args'
import { commandPorts } from './command-ports'
import { runLegacyImport } from './run'

/**
 * Operator command for the one-time legacy import (ADR-0066, ADR-0067).
 *
 * The package.json entry loads no env file. This process must not see the
 * app's database URLs. The password and the passphrase are prompts inside
 * a mode, never arguments and never read here.
 */
runLegacyImport(process.argv.slice(2), commandPorts()).then((result) => {
  if (result.message.length > 0)
    process.stderr.write(`${result.message}\n`)
  process.exitCode = result.exitCode
}).catch((error: unknown) => {
  const message = error instanceof LegacyImportArgsError
    ? error.message
    : 'The legacy import could not run.'
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
