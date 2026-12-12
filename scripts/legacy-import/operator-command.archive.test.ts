import type { ChildProcess } from 'node:child_process'
import type { BookerRow, BookingRow, BusinessPartnerRow, LegacyExport } from './export-model'
import type { TransportRequest, TransportResponse } from './ports'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { PART1_FILE_NAME, withArchive } from './archive'
import { writeCsvPack } from './csv-export'
import { bookerColumns, bookingColumns, businessPartnerColumns } from './export-shape'
import { emptyPart2, fakeTerminal, fakeTransport } from './fakes'
import { inventedAirportsFile } from './invented-airports'
import { runOperatorCommand } from './operator-command'
import { createTerminal, REPORT_FILE_NAME } from './terminal'
import { legacyImportWorkDirectory } from './work-directory'

/**
 * The real archive wired into list, check, import, and invent (ADR-0067).
 * GnuPG is the slow job. Fixtures are invented.
 */

const passphrase = 'import-passphrase-620'
const tenantId = '11111111-1111-4111-8111-111111111111'
const server = 'https://import.example.test'
const createdId = '99999999-9999-4999-8999-999999999999'

afterEach(() => {
  rmSync(legacyImportWorkDirectory(), { recursive: true, force: true })
})

it('list, check, and import use the archive and close it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-620-archive-'))
  const archive = join(directory, 'staging.gpg')
  const record = join(directory, 'record')
  try {
    await withArchive({
      archivePath: archive,
      passphrase,
      recordDirectory: record,
      create: true,
      body: async (store) => {
        await store.writePart2({
          ...emptyPart2(),
          locationPlan: {
            airportIata: 'NTH',
            locations: [{ name: 'Cedar Annex', kind: 'hotel', address: '2 Mill Road', priceZone: 'zone-cedar' }],
          },
        })
      },
    })
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)

    const listed = await runOperatorCommand(
      ['list', '--archive', archive, '--airports', inventedAirportsFile],
      { terminal: fakeTerminal({ passphrase }).terminal, ...closedTransport() },
    )
    expect(listed.exitCode).toBe(1)
    expect(listed.report[0]).toMatchObject({ class: 'stop', reason: 'export-shape', fault: 'missing' })
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)

    const refused = await runOperatorCommand(
      ['check', '--tenant', tenantId, '--server', server, '--archive', archive],
      {
        terminal: fakeTerminal({ passphrase: 'wrong-passphrase-620' }).terminal,
        ...closedTransport(),
      },
    )
    expect(refused.exitCode).toBe(1)
    expect(refused.report).toEqual([{ class: 'stop', reason: 'passphrase-rejected', record: 'archive' }])
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)

    const requests: TransportRequest[] = []
    const transport = fakeTransport(async (request) => {
      requests.push(request)
      return office(request)
    })
    const imported = await runOperatorCommand(
      ['import', '--tenant', tenantId, '--server', server, '--archive', archive, '--record', record],
      {
        terminal: createTerminal({
          async readLine(prompt) {
            if (prompt.startsWith('Email'))
              return 'operator@example.test'
            return 'yes'
          },
          async readSecret(prompt) {
            if (prompt.startsWith('Passphrase'))
              return passphrase
            return 'from-the-prompt'
          },
          write() {},
        }),
        transport: transport.transport,
      },
    )
    expect(imported.exitCode).toBe(0)
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
    expect(requests.some(request => request.method === 'POST' && request.path === '/api/locations')).toBe(true)
    const part1 = readFileSync(join(record, PART1_FILE_NAME), 'utf8')
    expect(part1).toContain(createdId)
    expect(part1).not.toContain('Cedar Annex')
    expect(part1).not.toContain('from-the-prompt')
    const report = readFileSync(join(record, REPORT_FILE_NAME), 'utf8')
    expect(report).not.toContain('Cedar Annex')
    expect(report).not.toContain('from-the-prompt')

    const opened = await withArchive({
      archivePath: archive,
      passphrase,
      recordDirectory: record,
      body: async store => store.readPart2(),
    })
    expect(opened.ok).toBe(true)
    if (opened.ok) {
      expect(opened.value.map).toEqual([
        { record: 'location', transferproId: createdId, sourceKey: 'cedar annex\n2 mill road' },
      ])
      expect(opened.value.target).toEqual({ tenantId, server })
    }
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
    rmSync(legacyImportWorkDirectory(), { recursive: true, force: true })
  }
})

const realPass = 'real-passphrase-621'
const rehearsalPass = 'rehearsal-passphrase-621'
const sourceGuest = 'Ada Marin'
const sourcePlace = 'South Town'

it('invent writes the rehearsal set and a later run leaves the real archive unchanged', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-621-'))
  const real = join(directory, 'real.gpg')
  const rehearsal = join(directory, 'rehearsal.gpg')
  try {
    await withArchive({
      archivePath: real,
      passphrase: realPass,
      create: true,
      body: async (store) => {
        await store.writePart2({ ...emptyPart2(), exportBytes: writeCsvPack(sampleExport()) })
      },
    })
    const before = readFileSync(real)
    const transport = fakeTransport(() => {
      throw new Error('invent sent a request')
    })
    const invented = await runOperatorCommand(
      ['invent', '--archive', real, '--rehearsal-archive', rehearsal, '--airports', inventedAirportsFile],
      { terminal: scripted([realPass, rehearsalPass, rehearsalPass]), transport: transport.transport },
    )
    expect(invented).toEqual({ exitCode: 0, message: '', report: [] })
    expect(readFileSync(real).equals(before)).toBe(true)
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
    expect(statSync(rehearsal).mode & 0o777).toBe(0o600)

    const bundle = await decryptBundle(directory, rehearsal, rehearsalPass)
    expect(bundle.includes('export-row-counts.json')).toBe(true)
    expect(bundle.includes('Klijenti.csv')).toBe(true)
    expect(bundle.includes('Rezervacije 2026.csv')).toBe(true)
    expect(bundle.includes('Poslovni partneri.csv')).toBe(true)
    expect(bundle.includes('North Field')).toBe(true)
    expect(bundle.includes(sourcePlace)).toBe(false)
    expect(bundle.includes(sourceGuest)).toBe(false)
    expect(bundle.includes('ada-621')).toBe(false)

    const listed = await runOperatorCommand(
      ['list', '--archive', rehearsal, '--airports', inventedAirportsFile],
      { terminal: scripted([rehearsalPass]), transport: transport.transport },
    )
    expect(listed.exitCode).toBe(0)
    expect(listed.report.some(line => line.reason === 'export-shape')).toBe(false)
    expect(JSON.stringify(listed.report)).not.toContain(sourcePlace)
    expect(JSON.stringify(listed.report)).not.toContain(sourceGuest)
    expect(readFileSync(real).equals(before)).toBe(true)
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
    rmSync(legacyImportWorkDirectory(), { recursive: true, force: true })
  }
})

it('a wrong passphrase changes nothing and does not create the rehearsal archive', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-621-wrong-'))
  const real = join(directory, 'real.gpg')
  const rehearsal = join(directory, 'rehearsal.gpg')
  try {
    await withArchive({
      archivePath: real,
      passphrase: realPass,
      create: true,
      body: async (store) => {
        await store.writePart2({ ...emptyPart2(), exportBytes: writeCsvPack(sampleExport()) })
      },
    })
    const before = readFileSync(real)
    const refused = await runOperatorCommand(
      ['invent', '--archive', real, '--rehearsal-archive', rehearsal, '--airports', inventedAirportsFile],
      { terminal: scripted(['wrong-passphrase-621']), ...closedTransport() },
    )
    expect(refused.report).toEqual([{ class: 'stop', reason: 'passphrase-rejected', record: 'archive' }])
    expect(existsSync(rehearsal)).toBe(false)
    expect(readFileSync(real).equals(before)).toBe(true)
    expect(existsSync(legacyImportWorkDirectory())).toBe(false)

    const mismatched = await runOperatorCommand(
      ['invent', '--archive', real, '--rehearsal-archive', rehearsal, '--airports', inventedAirportsFile],
      { terminal: scripted([realPass, rehearsalPass, 'other-passphrase-621']), ...closedTransport() },
    )
    expect(mismatched.report).toEqual([{ class: 'stop', reason: 'passphrase-rejected', record: 'archive' }])
    expect(existsSync(rehearsal)).toBe(false)
    expect(readFileSync(real).equals(before)).toBe(true)
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
    rmSync(legacyImportWorkDirectory(), { recursive: true, force: true })
  }
})

it('invent keeps the rehearsal target and replaces only the export', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-621-target-'))
  const real = join(directory, 'real.gpg')
  const rehearsal = join(directory, 'rehearsal.gpg')
  try {
    await withArchive({
      archivePath: real,
      passphrase: realPass,
      create: true,
      body: async (store) => {
        await store.writePart2({ ...emptyPart2(), exportBytes: writeCsvPack(sampleExport()) })
      },
    })
    await withArchive({
      archivePath: rehearsal,
      passphrase: rehearsalPass,
      create: true,
      body: async (store) => {
        await store.writePart2({ ...emptyPart2(), target: { tenantId, server } })
      },
    })
    const before = readFileSync(real)
    const invented = await runOperatorCommand(
      ['invent', '--archive', real, '--rehearsal-archive', rehearsal, '--airports', inventedAirportsFile],
      { terminal: scripted([realPass, rehearsalPass]), ...closedTransport() },
    )
    expect(invented.exitCode).toBe(0)
    expect(readFileSync(real).equals(before)).toBe(true)
    const opened = await withArchive({
      archivePath: rehearsal,
      passphrase: rehearsalPass,
      body: async store => store.readPart2(),
    })
    expect(opened.ok).toBe(true)
    if (!opened.ok)
      return
    expect(opened.value.target).toEqual({ tenantId, server })
    const text = Buffer.from(opened.value.exportBytes ?? []).toString('utf8')
    expect(text).toContain('North Field')
    expect(text).not.toContain(sourcePlace)
    expect(text).not.toContain(sourceGuest)
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
    rmSync(legacyImportWorkDirectory(), { recursive: true, force: true })
  }
})

function scripted(answers: readonly string[]) {
  let index = 0
  return createTerminal({
    async readLine() {
      return ''
    },
    async readSecret() {
      const answer = answers[index] ?? ''
      index += 1
      return answer
    },
    write() {},
  })
}

function sampleExport(): LegacyExport {
  return {
    bookers: [booker({ name: sourceGuest, bookerKey: 'ada-621' })],
    bookings: [booking({
      guest: sourceGuest,
      origin: sourcePlace,
      destination: 'North Field',
      bookingId: 'booking-621',
    })],
    businessPartners: [partner({ name: 'North Agency', partnerId: 'partner-621' })],
  }
}

function booker(values: Partial<BookerRow>): BookerRow {
  return { ...blank<BookerRow>(bookerColumns), ...values }
}

function booking(values: Partial<BookingRow>): BookingRow {
  return {
    ...blank<BookingRow>(bookingColumns),
    bookingDate: '2026-06-15',
    origin: sourcePlace,
    destination: 'North Field',
    ...values,
  }
}

function partner(values: Partial<BusinessPartnerRow>): BusinessPartnerRow {
  return { ...blank<BusinessPartnerRow>(businessPartnerColumns), ...values }
}

function blank<Row extends Record<string, string | number | null>>(
  columns: readonly { readonly property: string }[],
): Row {
  const row = {} as Row
  for (const column of columns)
    row[column.property as keyof Row] = null as Row[keyof Row]
  return row
}

/** Decrypt with GnuPG itself, so the assertion is not the module under test. */
async function decryptBundle(directory: string, archive: string, secret: string): Promise<Buffer> {
  const home = await mkdtemp(join(directory, 'gnupg-'))
  await chmod(home, 0o700)
  const output = join(directory, 'plain.bin')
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
    const child: ChildProcess = spawn('gpg', [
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
        reject(new Error(`gpg ${code}`))
    })
  })
}

function closedTransport() {
  return {
    transport: fakeTransport(() => {
      throw new Error('the archive run sent a request')
    }).transport,
  }
}

function office(request: TransportRequest): TransportResponse {
  if (request.path === '/api/auth/sign-out')
    return { status: 200, headers: {}, body: null }
  if (request.path === '/api/auth/sign-in/email')
    return { status: 200, headers: {}, body: null }
  if (request.path === '/api/session') {
    return {
      status: 200,
      headers: {},
      body: { tenantId, tenantName: 'North Yard', role: 'dispatcher' },
    }
  }
  if (request.method === 'GET' && request.path.startsWith('/api/partners'))
    return { status: 200, headers: {}, body: { partners: [] } }
  if (request.method === 'GET' && request.path.split('?')[0] === '/api/clients')
    return { status: 200, headers: {}, body: { clients: [] } }
  if (request.method === 'GET' && request.path.startsWith('/api/locations')) {
    return {
      status: 200,
      headers: {},
      body: {
        locations: [{
          id: '88888888-8888-4888-8888-888888888888',
          name: 'North Field',
          kind: 'airport',
          address: null,
          iata: 'NTH',
          place: null,
          archivedAt: null,
          embedUrl: null,
        }],
      },
    }
  }
  if (request.method === 'POST' && request.path === '/api/locations') {
    return {
      status: 200,
      headers: {},
      body: {
        id: createdId,
        name: 'Cedar Annex',
        kind: 'hotel',
        address: '2 Mill Road',
        iata: null,
        place: null,
        archivedAt: null,
        embedUrl: null,
      },
    }
  }
  return { status: 500, headers: {}, body: null }
}
