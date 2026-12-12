import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { LegacyImportArgsError, parseLegacyImportArgs } from './args'
import { commandPorts, LegacyImportPortError } from './command-ports'
import { fakeTerminal } from './fakes'
import { inventedAirportsFile } from './invented-airports'
import { runAdd } from './modes/add'
import { runCheck } from './modes/check'
import { runClose } from './modes/close'
import { runImport } from './modes/import-mode'
import { runInvent } from './modes/invent'
import { runList } from './modes/list'
import { legacyImportModes } from './registry'
import { parseReportLine } from './report'
import { finishMode, runLegacyImport } from './run'
import { createTerminal, REPORT_FILE_NAME } from './terminal'

import { LEGACY_IMPORT_WORK_DIRECTORY } from './work-directory'

const tenantId = '11111111-1111-4111-8111-111111111111'
const server = 'https://import.example.test'
const archive = join(resolve('..'), 'legacy-import-archive.gpg')
const record = join(resolve('..'), 'legacy-import-record')
const airports = join(resolve('..'), 'airports.json')

it('parses the mode, the tenant, the server, the archive, and the record directory', () => {
  expect(parseLegacyImportArgs([
    'check',
    '--tenant',
    tenantId,
    '--server',
    server,
    '--archive',
    archive,
    '--record',
    record,
  ])).toEqual({
    mode: 'check',
    tenantId,
    server,
    archive,
    recordDirectory: record,
  })

  expect(parseLegacyImportArgs([
    `--tenant=${tenantId}`,
    `--server=${server}`,
    `--archive=${archive}`,
    `--record=${record}`,
    'import',
  ])).toEqual({
    mode: 'import',
    tenantId,
    server,
    archive,
    recordDirectory: record,
  })

  expect(parseLegacyImportArgs(['list', '--airports', airports])).toEqual({ mode: 'list', airports })
  expect(() => parseLegacyImportArgs(['list'])).toThrow('List and invent need an airports file.')
  expect(() => parseLegacyImportArgs(['check', '--airports', airports])).toThrow('Only list and invent read an airports file.')
  expect(() => parseLegacyImportArgs(['list', '--airports', '.'])).toThrow('The airports file must be outside the checkout.')

  const file = join(resolve('..'), 'plain.csv')
  const rehearsal = join(resolve('..'), 'rehearsal-archive.gpg')
  expect(parseLegacyImportArgs(['add', '--archive', archive, '--file', file])).toEqual({
    mode: 'add',
    archive,
    file,
  })
  expect(parseLegacyImportArgs(['invent', '--archive', archive, '--rehearsal-archive', rehearsal, '--airports', airports])).toEqual({
    mode: 'invent',
    archive,
    rehearsalArchive: rehearsal,
    airports,
  })
  expect(() => parseLegacyImportArgs(['invent', '--archive', archive, '--rehearsal-archive', rehearsal])).toThrow('List and invent need an airports file.')
})

it('refuses a password or a passphrase without repeating the value', () => {
  const secret = 'slice615-argv-secret'
  const refused = [
    ['--password', secret],
    [`--password=${secret}`],
    ['--admin-password', secret],
    ['--passphrase', secret],
    [`--passphrase=${secret}`],
    [secret],
  ]

  expect(() => parseLegacyImportArgs(['--password', secret])).toThrow('Password must not be passed as an argument.')
  expect(() => parseLegacyImportArgs(['--passphrase', secret])).toThrow('A passphrase must not be passed as an argument.')
  expect(() => parseLegacyImportArgs([secret])).toThrow('Unknown mode.')

  for (const args of refused) {
    try {
      parseLegacyImportArgs(args)
      expect.fail('the parser accepted a secret')
    }
    catch (error) {
      expect(error).toBeInstanceOf(LegacyImportArgsError)
      expect((error as Error).message).not.toContain(secret)
    }
  }
})

it('refuses an unknown flag, a repeated flag, a bad tenant, a bad server, and a record directory inside the checkout', () => {
  expect(() => parseLegacyImportArgs(['list', '--output', 'plain.csv'])).toThrow('Unknown argument --output.')
  expect(() => parseLegacyImportArgs(['list', '--tenant', tenantId, '--tenant', tenantId])).toThrow('Repeated argument --tenant.')
  expect(() => parseLegacyImportArgs(['list', 'extra'])).toThrow('Unexpected argument.')
  expect(() => parseLegacyImportArgs([])).toThrow('pnpm legacy:import')
  expect(() => parseLegacyImportArgs(['list', '--tenant', 'not-a-uuid'])).toThrow('The tenant id is not valid.')
  expect(() => parseLegacyImportArgs(['list', '--server', 'import.example.test'])).toThrow('The server address is not valid.')
  expect(() => parseLegacyImportArgs(['list', '--server', 'http://import.example.test'])).toThrow('The server address must be HTTPS, or localhost.')
  expect(() => parseLegacyImportArgs(['list', '--server', 'https://user:slice615-server-secret@import.example.test'])).toThrow('The server address must not include a password.')
  try {
    parseLegacyImportArgs(['list', '--server', 'https://user:slice615-server-secret@import.example.test'])
  }
  catch (error) {
    expect((error as Error).message).not.toContain('slice615-server-secret')
  }
  expect(parseLegacyImportArgs(['list', '--server', 'http://localhost:3000', '--airports', airports]).server).toBe('http://localhost:3000')
  expect(parseLegacyImportArgs(['list', '--server', 'https://import.example.test', '--airports', airports]).server).toBe('https://import.example.test')
  expect(() => parseLegacyImportArgs(['list', '--record', LEGACY_IMPORT_WORK_DIRECTORY])).toThrow('The record directory must be outside the checkout.')
  expect(() => parseLegacyImportArgs(['list', '--record', '.'])).toThrow('The record directory must be outside the checkout.')
  expect(() => parseLegacyImportArgs(['add', '--archive', LEGACY_IMPORT_WORK_DIRECTORY, '--file', record])).toThrow('The archive path must be outside the checkout.')
  expect(() => parseLegacyImportArgs(['invent', '--rehearsal-archive', '.'])).toThrow('The archive path must be outside the checkout.')
  expect(() => parseLegacyImportArgs(['invent'])).toThrow('Invent needs an archive and a rehearsal archive.')
  expect(() => parseLegacyImportArgs(['invent', '--archive', archive])).toThrow('Invent needs an archive and a rehearsal archive.')
  expect(() => parseLegacyImportArgs(['list', '--rehearsal-archive', join(resolve('..'), 'rehearsal-archive.gpg')])).toThrow('Only invent opens a rehearsal archive.')
  const same = join(resolve('..'), 'legacy-import-621-same.gpg')
  expect(() => parseLegacyImportArgs(['invent', '--archive', same, '--rehearsal-archive', same])).toThrow('Invent reads one archive and writes a different one.')
  expect(() => parseLegacyImportArgs(['invent', '--archive', `${same}/.`, '--rehearsal-archive', same])).toThrow('Invent reads one archive and writes a different one.')
  expect(() => parseLegacyImportArgs(['add'])).toThrow('Add needs an archive and a file.')
  expect(() => parseLegacyImportArgs(['close'])).toThrow('Close needs an archive.')

  try {
    parseLegacyImportArgs(['list', '--tenant', 'not-a-uuid'])
  }
  catch (error) {
    expect((error as Error).message).not.toContain('not-a-uuid')
  }
})

it('invent is built and reads the export instead of answering not built yet', async () => {
  const rehearsal = join(resolve('..'), 'rehearsal-archive.gpg')
  await expect(runLegacyImport([
    'invent',
    '--archive',
    archive,
    '--rehearsal-archive',
    rehearsal,
    '--airports',
    inventedAirportsFile,
  ], commandPorts())).rejects.toBeInstanceOf(LegacyImportPortError)
})

it('registers each mode once, as its own module', () => {
  expect(Object.keys(legacyImportModes)).toEqual(['list', 'check', 'import', 'invent', 'add', 'close'])
  expect(legacyImportModes.list).toBe(runList)
  expect(legacyImportModes.check).toBe(runCheck)
  expect(legacyImportModes.import).toBe(runImport)
  expect(legacyImportModes.invent).toBe(runInvent)
  expect(legacyImportModes.add).toBe(runAdd)
  expect(legacyImportModes.close).toBe(runClose)
  expect(new Set(Object.values(legacyImportModes)).size).toBe(6)
})

it('the command entry runs with no env file and does not repeat a secret', () => {
  const secret = 'slice615-process-secret'
  const ran = spawnSync(process.execPath, [
    '--import',
    './scripts/register-ts.mjs',
    './scripts/legacy-import/main.ts',
    'check',
  ], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
  })
  expect(ran.status).toBe(1)
  expect(ran.stdout).toBe('')
  expect(ran.stderr).toBe('Check needs a tenant id and a server.\n')

  const listed = spawnSync(process.execPath, [
    '--import',
    './scripts/register-ts.mjs',
    './scripts/legacy-import/main.ts',
    'list',
  ], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
  })
  expect(listed.status).toBe(1)
  expect(listed.stdout).toBe('')
  expect(listed.stderr).toBe('List and invent need an airports file.\n')

  const spelling = 'West Strip Secret'
  const airportsDirectory = mkdtempSync(join(tmpdir(), 'legacy-import-642-entry-'))
  const airportsFile = join(airportsDirectory, 'airports.json')
  writeFileSync(airportsFile, JSON.stringify({ iata: 'NO', spellings: [spelling] }))
  try {
    const invalid = spawnSync(process.execPath, [
      '--import',
      './scripts/register-ts.mjs',
      './scripts/legacy-import/main.ts',
      'list',
      '--airports',
      airportsFile,
    ], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '' },
    })
    expect(invalid.status).toBe(1)
    expect(invalid.stdout).toBe('')
    expect(invalid.stderr).toBe('The airports file is not valid.\n')
    expect(invalid.stderr).not.toContain(spelling)
  }
  finally {
    rmSync(airportsDirectory, { recursive: true, force: true })
  }

  const refused = spawnSync(process.execPath, [
    '--import',
    './scripts/register-ts.mjs',
    './scripts/legacy-import/main.ts',
    '--password',
    secret,
  ], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '' },
  })
  expect(refused.status).toBe(1)
  expect(refused.stdout).toBe('')
  expect(refused.stderr).toContain('Password must not be passed as an argument.')
  expect(refused.stderr).not.toContain(secret)

  const piped = spawnSync(process.execPath, [
    '--import',
    './scripts/register-ts.mjs',
    './scripts/legacy-import/main.ts',
    'check',
    '--tenant',
    tenantId,
    '--server',
    'http://127.0.0.1:9',
  ], {
    encoding: 'utf8',
    timeout: 5_000,
    env: { PATH: process.env.PATH ?? '', LEGACY_IMPORT_PASSWORD: secret },
  })
  expect(piped.status).toBe(1)
  expect(piped.stdout).toBe('')
  expect(piped.stderr).toBe('Email and password are read from the terminal.\n')
  expect(piped.stderr).not.toContain(secret)
}, 20_000)

it('prints a built mode report into the record directory and exits 1 on a stop', () => {
  const line = parseReportLine({
    class: 'stop',
    reason: 'demo-tenant',
    record: 'tenant',
  })
  const reportLine = parseReportLine({
    class: 'report',
    reason: 'record-adopted',
    record: 'location',
    transferproId: '22222222-2222-4222-8222-222222222222',
  })
  const stopped = fakeTerminal({})
  const finished = finishMode({ built: true, report: [line] }, record, { ...commandPorts(), terminal: stopped.terminal })
  expect(finished.exitCode).toBe(1)
  expect(finished.message).toBe('')
  expect(stopped.reports).toEqual([{ lines: [line], recordDirectory: record }])

  const clear = fakeTerminal({})
  const ok = finishMode({ built: true, report: [reportLine] }, record, { ...commandPorts(), terminal: clear.terminal })
  expect(ok).toEqual({ exitCode: 0, message: '', report: [reportLine] })
  expect(clear.reports).toEqual([{ lines: [reportLine], recordDirectory: record }])
})

it('the export source and the staging store throw until their tickets land', async () => {
  const ports = commandPorts()
  await expect(ports.transport.send({ method: 'GET', path: '/api/session' })).rejects.toBeInstanceOf(LegacyImportPortError)
  await expect(ports.exportSource.read()).rejects.toBeInstanceOf(LegacyImportPortError)
  await expect(ports.staging.readPart1()).rejects.toBeInstanceOf(LegacyImportPortError)
  expect(ports.terminal.promptPassword).toBeTypeOf('function')
  ports.terminal.printReport({ lines: [], recordDirectory: undefined })
})

it('prints the fixed sentence when the plain original remains', () => {
  const terminal = fakeTerminal({})
  const finished = finishMode(
    { built: true, report: [], notice: 'plain-original-remains' },
    undefined,
    { ...commandPorts(), terminal: terminal.terminal },
  )
  expect(finished).toEqual({
    exitCode: 0,
    message: 'The plain original is still there.',
    report: [],
  })
  expect(finished.message).not.toContain('/')
})

it('writes the report in the operator directory and refuses one inside the checkout', () => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-report-'))
  const terminal = createTerminal({
    async readLine() {
      return ''
    },
    async readSecret() {
      return ''
    },
    write() {},
  })
  try {
    const line = parseReportLine({
      class: 'stop',
      reason: 'passphrase-rejected',
      record: 'archive',
    })
    terminal.printReport({ lines: [line], recordDirectory: directory })
    const written = JSON.parse(readFileSync(join(directory, REPORT_FILE_NAME), 'utf8')) as unknown
    expect(written).toEqual([line])
    expect(statSync(join(directory, REPORT_FILE_NAME)).mode & 0o777).toBe(0o600)
    expect(() => terminal.printReport({ lines: [], recordDirectory: '.' })).toThrow('The record directory must be outside the checkout.')
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
