import type { ReportLine } from './report'
import { expect, it } from 'vitest'
import { parseReportLine, reportFields, ReportLineError, reportReasons, stopReasons } from './report'

type ExtraReportField = Exclude<keyof ReportLine, 'class' | 'reason' | 'record' | 'rowId' | 'transferproId' | 'status' | 'requestId' | 'field' | 'fault' | 'sheet'>

const transferproId = '22222222-2222-4222-8222-222222222222'
const requestId = '33333333-3333-4333-8333-333333333333'

it('accepts a stop and a report line from the closed set', () => {
  expect(parseReportLine({
    class: 'stop',
    reason: 'demo-tenant',
    record: 'tenant',
  })).toEqual({
    class: 'stop',
    reason: 'demo-tenant',
    record: 'tenant',
  })

  expect(parseReportLine({
    class: 'report',
    reason: 'record-adopted',
    record: 'location',
    transferproId,
  })).toEqual({
    class: 'report',
    reason: 'record-adopted',
    record: 'location',
    transferproId,
  })

  expect(parseReportLine({
    class: 'stop',
    reason: 'verdict-invalid',
    record: 'review-list',
    rowId: 4,
  }).rowId).toBe(4)

  expect(parseReportLine({
    class: 'stop',
    reason: 'request-failed',
    record: 'client',
    status: 409,
    requestId,
  })).toMatchObject({ status: 409, requestId })

  expect(parseReportLine({
    class: 'stop',
    reason: 'request-failed',
    record: 'client',
    status: 502,
    requestId: 'req-slice-10',
  }).requestId).toBe('req-slice-10')

  expect(parseReportLine({
    class: 'stop',
    reason: 'route-limit',
    record: 'location',
    rowId: 2,
    field: 'name',
    fault: 'too-long',
  })).toMatchObject({ field: 'name', fault: 'too-long' })

  expect(parseReportLine({
    class: 'stop',
    reason: 'export-shape',
    record: 'review-list',
    sheet: 'Rezervacije 2026',
    field: 'Polazište',
    fault: 'missing',
    rowId: 3,
  })).toEqual({
    class: 'stop',
    reason: 'export-shape',
    record: 'review-list',
    sheet: 'Rezervacije 2026',
    field: 'Polazište',
    fault: 'missing',
    rowId: 3,
  })
})

it('rejects a reason from the wrong class', () => {
  expect(() => parseReportLine({
    class: 'report',
    reason: 'demo-tenant',
    record: 'tenant',
  })).toThrow(ReportLineError)
})

it('has no field that can carry free text, and the error does not repeat it', () => {
  const leaked = 'Ada Example, Harbour Street 1, ada@example.test, 12345678901'
  const rejected = [
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', note: leaked },
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', text: leaked },
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', name: leaked },
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', address: leaked },
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', email: leaked },
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', phone: leaked },
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', oib: leaked },
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', detail: leaked },
    { class: 'stop', reason: 'made-up', record: 'tenant' },
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', field: leaked },
    { class: 'stop', reason: 'demo-tenant', record: 'tenant', transferproId: leaked },
    { class: 'stop', reason: 'route-limit', record: 'location', rowId: 1, fault: leaked },
    { class: 'stop', reason: 'request-failed', record: 'client', status: 500, requestId: leaked },
    { class: 'stop', reason: 'export-shape', record: 'review-list', sheet: leaked },
    { class: 'stop', reason: 'export-shape', record: 'review-list', field: leaked, fault: 'invalid' },
    { class: 'stop', reason: 'route-limit', record: 'location', field: 'Polazište', fault: 'invalid' },
    { class: 'stop', reason: 'export-shape', record: 'review-list', field: 'name', fault: 'missing' },
    { class: 'stop', reason: 'route-limit', record: 'location', sheet: 'Klijenti', field: 'name', fault: 'invalid' },
  ]

  for (const line of rejected) {
    try {
      parseReportLine(line)
      expect.fail('a report line accepted free text')
    }
    catch (error) {
      expect(error).toBeInstanceOf(ReportLineError)
      expect((error as Error).message).toBe('The report line is not valid.')
      expect((error as Error).message).not.toContain(leaked)
      expect((error as Error).message).not.toContain('Ada')
    }
  }
})

it('the line type has no field beyond the closed set', () => {
  const marker: ExtraReportField extends never ? true : never = true
  expect(marker).toBe(true)
})

it('covers every stop and every report line in the closed set', () => {
  // The list is the spec's, written out here so the schema cannot grow quietly.
  expect([...stopReasons]).toEqual([
    'airport-not-found',
    'airport-archived',
    'verdict-invalid',
    'review-list-mismatch',
    'route-limit',
    'name-conflict',
    'mapped-record-missing',
    'staging-other-target',
    'demo-tenant',
    'no-active-tenant',
    'active-tenant-mismatch',
    'role-refused',
    'tenant-unconfirmed',
    'leftover-work-directory',
    'export-shape',
    'invented-value-matched',
    'confirmation-refused',
    'request-failed',
    'retry-after-too-long',
    'passphrase-rejected',
  ])
  expect([...reportReasons]).toEqual([
    'client-without-billing',
    'pair-kept-separate',
    'row-without-verdict',
    'record-adopted',
    'billing-already-present',
    'note-already-present',
    'same-name-after-import',
  ])
  for (const reason of stopReasons)
    expect(parseReportLine({ class: 'stop', reason, record: 'tenant' }).reason).toBe(reason)
  for (const reason of reportReasons)
    expect(parseReportLine({ class: 'report', reason, record: 'client' }).reason).toBe(reason)
  expect([...reportFields]).toEqual([
    'name',
    'kind',
    'address',
    'iata',
    'place',
    'legalName',
    'country',
    'oib',
    'vatId',
    'guestNameOnInvoice',
    'phone',
    'email',
    'note',
    'version',
  ])
})
