import type { Buffer } from 'node:buffer'
import process from 'node:process'
import { archiveMessages, LegacyImportArchiveError } from './archive-error'

/**
 * The archive passphrase (ADR-0067). It is read from the terminal, or one
 * line from stdin when there is no terminal, the same way the operator
 * password is read. It is never an argument, an environment variable, or
 * a file, and it is never written out.
 *
 * A second call reads the next line. Add uses that when it is creating
 * the archive, so the two entries can be compared before anything is written.
 */

let buffered = ''
let ended = false
let reading = false
const waiters: Array<(line: string | null) => void> = []

export function promptForPassphrase(label: string): Promise<string> {
  if (!process.stdin.isTTY)
    return readPipedPassphrase()
  return readHiddenPassphrase(label)
}

function readPipedPassphrase(): Promise<string> {
  ensurePipeReader()
  return new Promise((resolve, reject) => {
    waiters.push((line) => {
      if (line === null || line.length === 0)
        reject(new LegacyImportArchiveError(archiveMessages.passphraseRequired))
      else
        resolve(line)
    })
    drainPipe()
  })
}

function ensurePipeReader(): void {
  if (reading)
    return
  reading = true
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: Buffer | string) => {
    buffered += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    drainPipe()
  })
  process.stdin.on('end', () => {
    ended = true
    drainPipe()
  })
  process.stdin.resume()
}

function drainPipe(): void {
  while (waiters.length > 0) {
    const newline = buffered.indexOf('\n')
    if (newline === -1) {
      if (!ended)
        return
      if (buffered.length === 0) {
        waiters.shift()?.(null)
        continue
      }
      const rest = buffered
      buffered = ''
      waiters.shift()?.(rest)
      continue
    }
    const line = buffered.slice(0, newline).replace(/\r$/, '')
    buffered = buffered.slice(newline + 1)
    waiters.shift()?.(line)
  }
}

function readHiddenPassphrase(label: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin
    process.stderr.write(label)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let passphrase = ''
    function finish(error?: Error, value?: string) {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off('data', onData)
      process.stderr.write('\n')
      if (error !== undefined)
        reject(error)
      else if (value !== undefined)
        resolve(value)
    }
    function onData(char: string) {
      if (char === '\n' || char === '\r' || char === '\u0004') {
        if (passphrase.length === 0)
          finish(new LegacyImportArchiveError(archiveMessages.passphraseRequired))
        else
          finish(undefined, passphrase)
        return
      }
      // Raw mode swallows Ctrl+C. Restore the terminal and stop. Nothing
      // has been written yet: the prompt runs before the archive opens.
      if (char === '\u0003') {
        finish(new LegacyImportArchiveError(archiveMessages.passphraseRequired))
        return
      }
      if (char === '\u007F' || char === '\b') {
        passphrase = passphrase.slice(0, -1)
        return
      }
      if (char < ' ' && char !== '\t')
        return
      passphrase += char
    }
    stdin.on('data', onData)
  })
}
