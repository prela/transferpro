import type { TransportRequest, TransportResponse } from './ports'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { PART1_FILE_NAME, withArchive } from './archive'
import { emptyPart2, fakeTerminal, fakeTransport } from './fakes'
import { runOperatorCommand } from './operator-command'
import { createTerminal, REPORT_FILE_NAME } from './terminal'
import { legacyImportWorkDirectory } from './work-directory'

/**
 * The real archive wired into list, check, and import (ADR-0067).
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
      ['list', '--archive', archive],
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
