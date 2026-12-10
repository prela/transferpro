import type { ExportSheets } from './ports'
import { expect, it } from 'vitest'
import { emptyPart2, fakeExportSource, fakeStagingStore, fakeTerminal, fakeTransport } from './fakes'
import { parseReportLine } from './report'

it('records one request and returns the scripted response', async () => {
  const fake = fakeTransport(() => ({
    status: 200,
    headers: { 'retry-after': '1' },
    body: { ok: true },
  }))

  const response = await fake.transport.send({
    method: 'POST',
    path: '/api/locations',
    body: { name: 'invented-place' },
    expectedTenantId: '11111111-1111-4111-8111-111111111111',
  })

  expect(response.status).toBe(200)
  expect(response.headers['retry-after']).toBe('1')
  expect(fake.requests).toEqual([{
    method: 'POST',
    path: '/api/locations',
    body: { name: 'invented-place' },
    expectedTenantId: '11111111-1111-4111-8111-111111111111',
  }])
})

it('returns the three invented sheets it was given', async () => {
  const sheets: ExportSheets = [
    { name: 'bookings' as const, headers: ['column-a'], rows: [{ 'column-a': 'invented-cell' }] },
    { name: 'business-partners' as const, headers: ['column-b'], rows: [] },
    { name: 'bookers' as const, headers: ['column-c'], rows: [] },
  ]
  const source = fakeExportSource(sheets)
  await expect(source.read()).resolves.toEqual(sheets)
})

it('round-trips part 1 and part 2 in memory', async () => {
  const staging = fakeStagingStore()
  expect(await staging.store.readPart1()).toEqual([])
  expect(await staging.store.readPart2()).toEqual(emptyPart2())

  const part1 = [{
    transferproId: '22222222-2222-4222-8222-222222222222',
    record: 'location' as const,
    priceZone: 'zone-1',
    importedOn: '2026-01-07',
  }]
  const part2 = {
    ...emptyPart2(),
    target: {
      tenantId: '11111111-1111-4111-8111-111111111111',
      server: 'https://import.example.test',
    },
    map: [{
      record: 'location' as const,
      transferproId: '22222222-2222-4222-8222-222222222222',
      sourceKey: 'row-1',
    }],
    exportBytes: Uint8Array.from([1, 2, 3]),
  }

  await staging.store.writePart1(part1)
  await staging.store.writePart2(part2)

  expect(staging.snapshot()).toEqual({ part1, part2 })
})

it('prompts and prints a report without putting the password on the report', async () => {
  const record = '/tmp/legacy-import-record'
  const password = 'prompt-secret'
  const fake = fakeTerminal({
    email: 'operator@example.test',
    password,
    passphrase: 'prompt-passphrase',
    passphraseAgain: 'prompt-passphrase',
    confirm: true,
  })
  const line = parseReportLine({
    class: 'report',
    reason: 'record-adopted',
    record: 'partner',
    transferproId: '22222222-2222-4222-8222-222222222222',
  })

  await expect(fake.terminal.promptEmail()).resolves.toBe('operator@example.test')
  await expect(fake.terminal.promptPassword()).resolves.toBe(password)
  await expect(fake.terminal.promptPassphrase()).resolves.toBe('prompt-passphrase')
  await expect(fake.terminal.promptPassphraseAgain()).resolves.toBe('prompt-passphrase')
  await expect(fake.terminal.confirm({ tenantName: 'Tenant A', role: 'dispatcher' })).resolves.toBe(true)
  fake.terminal.printReport({ lines: [line], recordDirectory: record })

  expect(fake.prompts).toEqual(['email', 'password', 'passphrase', 'passphrase-again', 'confirm:dispatcher'])
  expect(JSON.stringify(fake.reports)).not.toContain(password)
  expect(JSON.stringify(fake.reports)).not.toContain('prompt-passphrase')
  expect(fake.reports).toEqual([{ lines: [line], recordDirectory: record }])
})
