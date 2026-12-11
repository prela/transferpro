import type { ChildProcess } from 'node:child_process'
import type { Part2 } from './ports'
import { Buffer } from 'node:buffer'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { PART1_FILE_NAME, withArchive } from './archive'
import { fakePorts, fakeTerminal } from './fakes'
import { runLegacyImport } from './run'
import { legacyImportWorkDirectory } from './work-directory'

/**
 * Seam 2: the archive lifecycle with real GnuPG (ADR-0067).
 * The fast suite does not run this file. The slow CI job does.
 * Fixtures are invented. Nothing here is a row of the export.
 *
 * The harness deletes a leftover work directory after each test. The
 * product does not: a leftover stops the next run until close.
 */

const passphrase = 'archive-passphrase-616'
const otherPassphrase = 'rehearsal-passphrase-616'
const row = 'invented-616-row\n'
const secondRow = 'invented-616-second\n'
const tenantId = '11111111-1111-4111-8111-111111111111'
const transferproId = '22222222-2222-4222-8222-222222222222'

afterEach(() => {
  rmSync(legacyImportWorkDirectory(), { recursive: true, force: true })
})

it('creates the archive, asks twice, leaves the original, and round-trips through GnuPG', async () => {
  await withFixture(async ({ directory, archive, file }) => {
    const first = await runAdd(archive, file, passphrase)
    expect(first.terminal.prompts).toEqual(['passphrase', 'passphrase-again'])
    expect(first.result).toMatchObject({
      exitCode: 0,
      message: 'The plain original is still there.',
      report: [],
    })
    expect(readFileSync(file, 'utf8')).toBe(row)
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
    expect(statSync(archive).mode & 0o777).toBe(0o600)
    expect(readFileSync(archive).includes(passphrase)).toBe(false)
    const bundle = await decryptBundle(directory, archive, passphrase)
    expect(bundle.includes(row)).toBe(true)
    expect(bundle.includes('invented-export-616.csv')).toBe(true)
    expect(bundle.includes(passphrase)).toBe(false)

    const again = join(directory, 'second.csv')
    writeFileSync(again, secondRow, { mode: 0o600 })
    const second = await runAdd(archive, again, passphrase)
    expect(second.terminal.prompts).toEqual(['passphrase'])
    expect(second.result.exitCode).toBe(0)
    expect(readFileSync(again, 'utf8')).toBe(secondRow)
    const both = await decryptBundle(directory, archive, passphrase)
    expect(both.includes(row)).toBe(true)
    expect(both.includes(secondRow)).toBe(true)
  })
})

it('the operator command reads the passphrase from the prompt and not from the environment', async () => {
  await withFixture(async ({ directory, archive, file }) => {
    const ran = spawnSync(process.execPath, [
      '--import',
      './scripts/register-ts.mjs',
      './scripts/legacy-import/main.ts',
      'add',
      '--archive',
      archive,
      '--file',
      file,
    ], {
      input: `${passphrase}\n${passphrase}\n`,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '',
        BACKUP_GPG_PASSPHRASE: 'wrong-env-passphrase',
      },
    })
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.stderr).toContain('The plain original is still there.')
    expect(ran.stderr).not.toContain(passphrase)
    expect(ran.stderr).not.toContain('invented-616-row')
    expect(ran.stderr).not.toContain('invented-export-616.csv')
    expect(ran.stdout).not.toContain(passphrase)
    expect(readFileSync(file, 'utf8')).toBe(row)
    const bundle = await decryptBundle(directory, archive, passphrase)
    expect(bundle.includes(row)).toBe(true)
  })
})

it('a mismatched passphrase creates nothing', async () => {
  await withFixture(async ({ archive, file }) => {
    const run = await runAdd(archive, file, passphrase, 'other-passphrase-616')
    expect(run.terminal.prompts).toEqual(['passphrase', 'passphrase-again'])
    expect(run.result.exitCode).toBe(1)
    expect(run.result.report).toEqual([{
      class: 'stop',
      reason: 'passphrase-rejected',
      record: 'archive',
    }])
    expect(existsSync(archive)).toBe(false)
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe(row)
  })
})

it('a wrong passphrase stops and changes nothing', async () => {
  await withFixture(async ({ directory, archive, file }) => {
    expect((await runAdd(archive, file, passphrase)).result.exitCode).toBe(0)
    const before = readFileSync(archive)
    const mode = statSync(archive).mode
    const other = join(directory, 'other.csv')
    writeFileSync(other, 'invented-not-added\n', { mode: 0o600 })
    const run = await runAdd(archive, other, 'wrong-passphrase-616')
    expect(run.terminal.prompts).toEqual(['passphrase'])
    expect(run.result.exitCode).toBe(1)
    expect(run.result.report).toEqual([{
      class: 'stop',
      reason: 'passphrase-rejected',
      record: 'archive',
    }])
    expect(readFileSync(archive).equals(before)).toBe(true)
    expect(statSync(archive).mode).toBe(mode)
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
    expect(readFileSync(other, 'utf8')).toBe('invented-not-added\n')
    const bundle = await decryptBundle(directory, archive, passphrase)
    expect(bundle.includes('invented-not-added')).toBe(false)
  })
})

it('opens with mode 0700 under umask 077 and closes the archive to mode 0600', async () => {
  await withFixture(async ({ archive }) => {
    const opened = await withArchive({
      archivePath: archive,
      passphrase,
      create: true,
      body: async (store) => {
        const info = statSync(legacyImportWorkDirectory())
        expect(info.isDirectory()).toBe(true)
        expect(info.mode & 0o777).toBe(0o700)
        expect(process.umask()).toBe(0o077)
        await store.addFile('note.csv', Buffer.from('invented-note\n'))
      },
    })
    expect(opened.ok).toBe(true)
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
    expect(statSync(archive).mode & 0o777).toBe(0o600)
  })
})

it('closes the archive when the run throws', async () => {
  await withFixture(async ({ directory, archive }) => {
    await expect(withArchive({
      archivePath: archive,
      passphrase,
      create: true,
      body: async (store) => {
        await store.addFile('note.csv', Buffer.from('invented-after-error\n'))
        throw new Error('boom')
      },
    })).rejects.toThrow('boom')
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
    const bundle = await decryptBundle(directory, archive, passphrase)
    expect(bundle.includes('invented-after-error\n')).toBe(true)
  })
})

it('a read leaves the archive byte for byte, including when another archive is written', async () => {
  await withFixture(async ({ directory, archive, file }) => {
    expect((await runAdd(archive, file, passphrase)).result.exitCode).toBe(0)
    const before = readFileSync(archive)
    const read = await withArchive({
      archivePath: archive,
      passphrase,
      body: async (store) => {
        expect((await store.readPart2()).exportBytes).toBeNull()
      },
    })
    expect(read.ok).toBe(true)
    expect(readFileSync(archive).equals(before)).toBe(true)

    const rehearsal = join(directory, 'rehearsal.gpg')
    const written = await withArchive({
      archivePath: rehearsal,
      passphrase: otherPassphrase,
      create: true,
      body: async (store) => {
        await store.addFile('rehearsal.csv', Buffer.from('invented-rehearsal\n'))
      },
    })
    expect(written.ok).toBe(true)
    expect(readFileSync(archive).equals(before)).toBe(true)
    const rehearsalBundle = await decryptBundle(directory, rehearsal, otherPassphrase)
    expect(rehearsalBundle.includes('invented-rehearsal\n')).toBe(true)
    expect(rehearsalBundle.includes(row)).toBe(false)
  })
})

it('keeps part 1 and the report outside the archive, with only the four provenance fields', async () => {
  await withFixture(async ({ directory, archive }) => {
    const record = join(directory, 'record')
    const sourceKey = 'invented-source-key'
    const part2: Part2 = {
      target: { tenantId, server: 'https://import.example.test' },
      map: [{ record: 'location', transferproId, sourceKey }],
      hostContacts: [],
      businessPartnerContacts: [],
      reviewLists: [{ name: 'locations.csv', bytes: Buffer.from('row,verdict\n') }],
      exportBytes: Buffer.from('invented-export'),
      locationPlan: {
        airportIata: null,
        locations: [{ name: 'Cedar House', kind: 'hotel', address: '1 Lane', priceZone: 'Zone South' }],
      },
      clientPartnerPlan: {
        clients: [{
          rowId: 1,
          name: 'North Agency',
          kind: 'agency',
          billing: {
            legalName: 'North Agency',
            country: 'HR',
            oib: '12345678903',
            vatId: null,
            address: '1 Lane, 10000, South Town',
            guestNameOnInvoice: false,
          },
          note: 'Rok plaćanja: 14',
        }],
        partners: [{
          rowId: 1,
          name: 'North Agency',
          phone: '+385 21 555',
          email: 'ops@north.test',
          note: 'Rok plaćanja: 14',
        }],
      },
    }
    const opened = await withArchive({
      archivePath: archive,
      passphrase,
      recordDirectory: record,
      create: true,
      body: async (store) => {
        await store.writePart1([{
          transferproId,
          record: 'location',
          priceZone: 'Zone South',
          importedOn: '2026-01-07',
        }])
        await store.writePart2(part2)
      },
    })
    expect(opened.ok).toBe(true)
    const part1 = JSON.parse(readFileSync(join(record, PART1_FILE_NAME), 'utf8')) as unknown[]
    expect(part1).toEqual([{
      transferproId,
      record: 'location',
      priceZone: 'Zone South',
      importedOn: '2026-01-07',
    }])
    expect(Object.keys(part1[0] as object)).toEqual(['transferproId', 'record', 'priceZone', 'importedOn'])
    expect(readFileSync(join(record, PART1_FILE_NAME), 'utf8')).not.toContain(sourceKey)
    expect(statSync(join(record, PART1_FILE_NAME)).mode & 0o777).toBe(0o600)

    const again = await withArchive({
      archivePath: archive,
      passphrase,
      recordDirectory: record,
      body: async (store) => {
        expect(await store.readPart1()).toEqual([{
          transferproId,
          record: 'location',
          priceZone: 'Zone South',
          importedOn: '2026-01-07',
        }])
        const stored = await store.readPart2()
        expect(stored.target).toEqual(part2.target)
        expect(stored.map).toEqual(part2.map)
        expect(stored.hostContacts).toEqual(part2.hostContacts)
        expect(stored.businessPartnerContacts).toEqual(part2.businessPartnerContacts)
        expect(stored.locationPlan).toEqual(part2.locationPlan)
        expect(stored.clientPartnerPlan).toEqual(part2.clientPartnerPlan)
        expect(stored.reviewLists.map(list => ({
          name: list.name,
          text: Buffer.from(list.bytes).toString('utf8'),
        }))).toEqual([{ name: 'locations.csv', text: 'row,verdict\n' }])
        expect(Buffer.from(stored.exportBytes ?? []).toString('utf8')).toBe('invented-export')
      },
    })
    expect(again.ok).toBe(true)

    const tampered = join(record, PART1_FILE_NAME)
    writeFileSync(tampered, `${JSON.stringify([{
      transferproId,
      record: 'location',
      priceZone: 'Zone South',
      importedOn: '2026-01-07',
      name: 'Ada Invented',
    }])}\n`)
    await expect(withArchive({
      archivePath: archive,
      passphrase,
      recordDirectory: record,
      body: async (store) => {
        await store.readPart1()
      },
    })).rejects.toThrow('The permanent record is not valid.')
    try {
      await withArchive({
        archivePath: archive,
        passphrase,
        recordDirectory: record,
        body: async (store) => {
          await store.readPart1()
        },
      })
    }
    catch (error) {
      expect((error as Error).message).not.toContain('Ada')
    }

    await expect(withArchive({
      archivePath: archive,
      passphrase,
      recordDirectory: '.',
      body: async (store) => {
        await store.writePart1([])
      },
    })).rejects.toThrow('The record directory must be outside the checkout.')
  })
})

it('a leftover work directory stops the next run until close, and a wrong passphrase changes nothing', async () => {
  await withFixture(async ({ directory, archive, file }) => {
    expect((await runAdd(archive, file, passphrase)).result.exitCode).toBe(0)
    const before = readFileSync(archive)
    const ready = join(directory, 'ready')
    const child = await holdOpen(archive, passphrase, ready)
    try {
      child.kill('SIGKILL')
      await exited(child)
    }
    finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL')
    }
    expect(existsSync(legacyImportWorkDirectory())).toBe(true)

    const blocked = await runAdd(archive, file, passphrase)
    expect(blocked.terminal.prompts).toEqual([])
    expect(blocked.result.exitCode).toBe(1)
    expect(blocked.result.report).toEqual([{
      class: 'stop',
      reason: 'leftover-work-directory',
      record: 'archive',
    }])
    expect(readFileSync(archive).equals(before)).toBe(true)
    expect(existsSync(legacyImportWorkDirectory())).toBe(true)

    const wrong = await runClose(archive, 'wrong-passphrase-616')
    expect(wrong.result.exitCode).toBe(1)
    expect(wrong.result.report).toEqual([{
      class: 'stop',
      reason: 'passphrase-rejected',
      record: 'archive',
    }])
    expect(readFileSync(archive).equals(before)).toBe(true)
    expect(existsSync(legacyImportWorkDirectory())).toBe(true)

    const closed = await runClose(archive, passphrase)
    expect(closed.terminal.prompts).toEqual(['passphrase'])
    expect(closed.result).toMatchObject({ exitCode: 0, message: '', report: [] })
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
    const bundle = await decryptBundle(directory, archive, passphrase)
    expect(bundle.includes('held-export')).toBe(true)
    expect(bundle.includes(row)).toBe(true)

    const clear = await runClose(archive, passphrase)
    expect(clear.terminal.prompts).toEqual([])
    expect(clear.result).toMatchObject({
      exitCode: 0,
      message: 'There is no work directory to close.',
    })
  })
})

it('close drops an incomplete open and does not replace the archive', async () => {
  await withFixture(async ({ directory, archive, file }) => {
    expect((await runAdd(archive, file, passphrase)).result.exitCode).toBe(0)
    const before = readFileSync(archive)
    const work = legacyImportWorkDirectory()
    const added = join(work, 'content', 'added')
    mkdirSync(added, { recursive: true, mode: 0o700 })
    writeFileSync(join(added, 'partial.csv'), 'invented-partial\n', { mode: 0o600 })

    const wrong = await runClose(archive, 'wrong-passphrase-616')
    expect(wrong.result.report).toEqual([{
      class: 'stop',
      reason: 'passphrase-rejected',
      record: 'archive',
    }])
    expect(readFileSync(archive).equals(before)).toBe(true)
    expect(existsSync(work)).toBe(true)

    const closed = await runClose(archive, passphrase)
    expect(closed.result.exitCode).toBe(0)
    expect(existsSync(work)).toBe(false)
    expect(readFileSync(archive).equals(before)).toBe(true)
    const bundle = await decryptBundle(directory, archive, passphrase)
    expect(bundle.includes('invented-partial')).toBe(false)
    expect(bundle.includes(row)).toBe(true)
  })
})

it('an interrupt encrypts the open archive and removes the work directory', async () => {
  await withFixture(async ({ directory, archive, file }) => {
    expect((await runAdd(archive, file, passphrase)).result.exitCode).toBe(0)
    const ready = join(directory, 'ready')
    const child = await holdOpen(archive, passphrase, ready)
    try {
      child.kill('SIGINT')
      expect(await exited(child)).toBe(130)
    }
    finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL')
    }
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
    const bundle = await decryptBundle(directory, archive, passphrase)
    expect(bundle.includes('held-export')).toBe(true)
    expect(bundle.includes(row)).toBe(true)
  })
})

async function withFixture(run: (paths: {
  readonly directory: string
  readonly archive: string
  readonly file: string
}) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-archive-'))
  const archive = join(directory, 'staging.gpg')
  const file = join(directory, 'invented-export-616.csv')
  writeFileSync(file, row, { mode: 0o600 })
  try {
    await run({ directory, archive, file })
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
    rmSync(legacyImportWorkDirectory(), { recursive: true, force: true })
  }
}

async function runAdd(archive: string, file: string, first: string, again = first) {
  const terminal = fakeTerminal({ passphrase: first, passphraseAgain: again })
  const result = await runLegacyImport(
    ['add', '--archive', archive, '--file', file],
    fakePorts({ terminal: terminal.terminal }),
  )
  return { result, terminal }
}

async function runClose(archive: string, first: string) {
  const terminal = fakeTerminal({ passphrase: first })
  const result = await runLegacyImport(
    ['close', '--archive', archive],
    fakePorts({ terminal: terminal.terminal }),
  )
  return { result, terminal }
}

async function holdOpen(archive: string, secret: string, ready: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, [
    '--import',
    './scripts/register-ts.mjs',
    './scripts/legacy-import/archive-hold.ts',
    archive,
    ready,
  ], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH ?? '' },
  })
  const stderr: Buffer[] = []
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr.push(chunk)
  })
  child.stdin?.write(`${secret}\n`)
  child.stdin?.end()
  const start = Date.now()
  while (!existsSync(ready)) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(Buffer.concat(stderr).toString('utf8') || 'the hold exited')
    if (Date.now() - start > 20_000)
      throw new Error(Buffer.concat(stderr).toString('utf8') || 'the hold did not open')
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  return child
}

function exited(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve(child.exitCode)
      return
    }
    child.on('exit', code => resolve(code))
  })
}

/** Decrypt with GnuPG itself, not through the archive module. */
async function decryptBundle(directory: string, archive: string, secret: string): Promise<Buffer> {
  const home = await mkdtemp(join(directory, 'gnupg-'))
  await chmod(home, 0o700)
  const output = join(directory, `plain-${Date.now()}.bin`)
  try {
    await runGpg(home, secret, ['--decrypt', '--output', output, archive])
    return await readFile(output)
  }
  finally {
    await rm(output, { force: true })
    await rm(home, { recursive: true, force: true })
  }
}

function runGpg(home: string, secret: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('gpg', [
      '--batch',
      '--yes',
      '--no-tty',
      '--pinentry-mode',
      'loopback',
      '--no-symkey-cache',
      '--homedir',
      home,
      '--passphrase-fd',
      '3',
      ...args,
    ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
    const errors: Buffer[] = []
    child.stderr?.on('data', (chunk: Buffer) => {
      errors.push(chunk)
    })
    const phrase = child.stdio[3]
    if (phrase === null || phrase === undefined || !('write' in phrase) || !('end' in phrase)) {
      child.kill()
      reject(new Error('gpg'))
      return
    }
    phrase.write(`${secret}\n`)
    phrase.end()
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0)
        resolve()
      else
        reject(new Error(Buffer.concat(errors).toString('utf8') || `gpg ${code}`))
    })
  })
}
