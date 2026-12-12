import type { Terminal } from './ports'
import type { ReportLine } from './report'
import { chmodSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { isInsideCheckout, LegacyImportArgsError } from './args'
import { LegacyImportInterrupted, OperatorPromptError } from './operator-error'
import { promptForPassphrase } from './passphrase-prompt'

/**
 * The real terminal. The email is echoed. The password and the passphrase
 * are not. The password is not read from the environment or from a file:
 * a pipe is refused, because sign-in asks for the prompt. The passphrase
 * is the archive prompt. When there is no terminal it reads one line from
 * stdin, and a second line when add is creating the archive.
 *
 * The screen shows a fixed sentence per report line. The file is the same
 * lines as JSON. A Tenant name is printed only for the confirmation, and
 * it is not written into the file.
 */

export const REPORT_FILE_NAME = 'legacy-import-report.json'

export interface TerminalIo {
  readonly readLine: (prompt: string) => Promise<string>
  readonly readSecret: (prompt: string) => Promise<string>
  readonly write: (text: string) => void
  readonly writeReport?: (text: string) => void
}

export function createTerminal(io?: TerminalIo): Terminal {
  const readLine = io?.readLine ?? defaultReadLine
  const readSecret = io?.readSecret ?? defaultReadSecret
  const prompt = io?.write ?? (text => process.stderr.write(text))
  const reportOut = io?.writeReport ?? io?.write ?? (text => process.stdout.write(text))

  /**
   * A supplied reader is the test. The real command uses the archive
   * prompt, which keeps a pipe as one line per question.
   */
  function readPassphrase(label: string): Promise<string> {
    if (io?.readSecret) {
      return io.readSecret(label).then((passphrase) => {
        if (passphrase.length === 0)
          throw new OperatorPromptError('A passphrase is required.')
        return passphrase
      })
    }
    return promptForPassphrase(label)
  }

  return {
    async promptEmail() {
      const email = (await readLine('Email: ')).trim()
      if (email.length === 0)
        throw new OperatorPromptError('Email is required.')
      return email
    },
    async promptPassword() {
      const password = await readSecret('Password: ')
      if (password.length === 0)
        throw new OperatorPromptError('Password is required.')
      return password
    },
    promptPassphrase() {
      return readPassphrase('Passphrase: ')
    },
    promptPassphraseAgain() {
      return readPassphrase('Passphrase again: ')
    },
    async confirm(input) {
      prompt(`Tenant: ${input.tenantName}\nRole: ${input.role}\n`)
      const answer = (await readLine('Type yes to continue: ')).trim().toLowerCase()
      return answer === 'yes'
    },
    printReport(report) {
      const text = reportScreen(report.lines)
      if (text.length > 0)
        reportOut(text)
      if (report.recordDirectory === undefined)
        return
      // Argument parsing already refuses this. The direct call is the same
      // rule for a caller that did not go through the parser.
      if (isInsideCheckout(report.recordDirectory))
        throw new LegacyImportArgsError('The record directory must be outside the checkout.')
      // The operator names the directory. Creating it would make a path
      // they did not prepare, so a missing directory is a stop.
      try {
        if (!statSync(report.recordDirectory).isDirectory())
          throw new OperatorPromptError('The report could not be written.')
        const target = join(report.recordDirectory, REPORT_FILE_NAME)
        writeFileSync(target, `${JSON.stringify(report.lines, null, 2)}\n`, { mode: 0o600 })
        chmodSync(target, 0o600)
      }
      catch (error) {
        if (error instanceof OperatorPromptError)
          throw error
        throw new OperatorPromptError('The report could not be written.')
      }
    },
  }
}

/**
 * One sentence a person can read. Status and request id are the only
 * values, and both are already on the line. Nothing from the export.
 */
export function reportScreen(lines: readonly ReportLine[]): string {
  if (lines.length === 0)
    return ''
  return `${lines.map(screenLine).join('\n')}\n`
}

function screenLine(line: ReportLine): string {
  if (line.reason === 'no-active-tenant')
    return withStatus('The operator\'s account must be a Member of the target Tenant only.', line)
  if (line.reason === 'active-tenant-mismatch')
    return 'The active Tenant is not the target.'
  if (line.reason === 'role-refused')
    return 'The role is not Admin or Dispatcher.'
  if (line.reason === 'demo-tenant')
    return 'The target is the demo Tenant.'
  if (line.reason === 'confirmation-refused')
    return 'The operator did not confirm.'
  if (line.reason === 'airport-not-found')
    return 'The airport is not in the Tenant.'
  if (line.reason === 'airport-archived')
    return 'The airport is archived.'
  if (line.reason === 'invented-value-matched')
    return 'An invented value matched the source.'
  if (line.reason === 'route-limit')
    return 'A planned record breaks a limit of its route.'
  if (line.reason === 'name-conflict')
    return 'A record already in the Tenant has the same name and other details.'
  if (line.reason === 'mapped-record-missing')
    return 'A mapped record is not in the Tenant.'
  if (line.reason === 'staging-other-target')
    return 'The staging set was written for another target.'
  if (line.reason === 'client-without-billing')
    return 'A Client enters without billing details.'
  if (line.reason === 'record-adopted')
    return 'A record was adopted.'
  if (line.reason === 'billing-already-present')
    return 'Billing details were already there.'
  if (line.reason === 'note-already-present')
    return 'A Client note was already there.'
  if (line.reason === 'same-name-after-import')
    return 'A record with the same name was not created or adopted by this run.'
  if (line.reason === 'retry-after-too-long')
    return withStatus('The server asked for a wait longer than 60 seconds.', line)
  if (line.reason === 'request-failed')
    return withStatus('The request failed.', line)
  return `${line.class} ${line.reason} ${line.record}`
}

function withStatus(sentence: string, line: ReportLine): string {
  const status = line.status === undefined ? '' : ` status ${line.status}`
  const request = line.requestId === undefined ? '' : ` request ${line.requestId}`
  return `${sentence}${status}${request}`
}

function assertTerminal(): void {
  if (!process.stdin.isTTY)
    throw new OperatorPromptError('Email and password are read from the terminal.')
}

function defaultReadLine(prompt: string): Promise<string> {
  assertTerminal()
  return new Promise((resolve, reject) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true })
    const onInterrupt = () => {
      rl.close()
      reject(new LegacyImportInterrupted())
    }
    process.once('SIGINT', onInterrupt)
    rl.question(prompt, (answer) => {
      process.off('SIGINT', onInterrupt)
      rl.close()
      resolve(answer)
    })
  })
}

/**
 * The same raw mode as `scripts/read-password.ts`. The characters stay in
 * the local variable. Backspace edits that variable and is not echoed.
 */
function defaultReadSecret(prompt: string): Promise<string> {
  assertTerminal()
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    process.stderr.write(prompt)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let secret = ''
    function finish(error?: Error, value?: string) {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off('data', onData)
      process.stderr.write('\n')
      if (error)
        reject(error)
      else if (value !== undefined)
        resolve(value)
    }
    function onData(char: string) {
      if (char === '\n' || char === '\r' || char === '\u0004') {
        finish(undefined, secret)
        return
      }
      if (char === '\u0003') {
        finish(new LegacyImportInterrupted())
        return
      }
      if (char === '\u007F' || char === '\b') {
        secret = secret.slice(0, -1)
        return
      }
      if (char < ' ' && char !== '\t')
        return
      secret += char
    }
    stdin.on('data', onData)
  })
}
