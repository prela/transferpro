import { Buffer } from 'node:buffer'
import { writeFileSync } from 'node:fs'
import process from 'node:process'
import { withArchive } from './archive'
import { archiveMessages, LegacyImportArchiveError } from './archive-error'

/**
 * Sits inside an open archive until SIGINT, SIGTERM, or SIGKILL.
 * The archive tests spawn this file to prove an interrupt closes the
 * archive and a kill leaves the work directory. It is not an operator mode.
 * The passphrase is the first line of stdin, never an argument.
 */

const archivePath = process.argv[2]
const readyPath = process.argv[3]

if (archivePath === undefined || readyPath === undefined) {
  process.stderr.write('The archive hold could not run.\n')
  process.exitCode = 1
}
else {
  void hold(archivePath, readyPath).catch((error: unknown) => {
    const message = error instanceof LegacyImportArchiveError
      ? error.message
      : 'The archive hold could not run.'
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
  })
}

async function hold(archive: string, ready: string): Promise<void> {
  const passphrase = await readPassphrase()
  const opened = await withArchive({
    archivePath: archive,
    passphrase,
    body: async (store) => {
      const part2 = await store.readPart2()
      await store.writePart2({
        ...part2,
        exportBytes: Buffer.from('held-export'),
      })
      writeFileSync(ready, 'ready', { mode: 0o600 })
      // A pending promise is not an event-loop handle. Without this timer
      // the process exits when stdin closes, and the interrupt never runs.
      const keepAlive = setInterval(() => {}, 60_000)
      try {
        await new Promise<void>(() => {})
      }
      finally {
        clearInterval(keepAlive)
      }
    },
  })
  if (!opened.ok)
    throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
}

function readPassphrase(): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffered = ''
    let settled = false
    function finish(error?: Error, value?: string) {
      if (settled)
        return
      settled = true
      process.stdin.pause()
      if (error !== undefined)
        reject(error)
      else if (value !== undefined)
        resolve(value)
    }
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk: string) => {
      buffered += chunk
      const newline = buffered.indexOf('\n')
      if (newline === -1)
        return
      const line = buffered.slice(0, newline).replace(/\r$/, '')
      if (line.length === 0)
        finish(new LegacyImportArchiveError(archiveMessages.passphraseRequired))
      else
        finish(undefined, line)
    })
    process.stdin.on('end', () => {
      const line = buffered.replace(/\r?\n$/, '')
      if (line.length === 0)
        finish(new LegacyImportArchiveError(archiveMessages.passphraseRequired))
      else
        finish(undefined, line)
    })
  })
}
