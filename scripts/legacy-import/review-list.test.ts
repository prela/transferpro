import type { LocationReviewRow } from './review-list'
import { expect, it } from 'vitest'
import { readLocationReviewRows, writeLocationReviewRows } from './review-list'

/**
 * The written CSV is what a spreadsheet opens. A leading formula
 * character has to stay text there, and the reader must see that text.
 */

function row(name: string): LocationReviewRow {
  return {
    rowId: '1',
    section: 'might-be-one-place',
    fingerprint: 'abc',
    name,
    address: '1 Lane',
    otherName: 'Birch Inn',
    otherAddress: '1 Lane',
    verdict: '',
    survivingName: '',
    survivingAddress: '',
    placeName: '',
  }
}

function written(name: string): string {
  return new TextDecoder().decode(writeLocationReviewRows('abc', [row(name)]))
}

it('prefixes a formula character with a quote before it quotes the cell', () => {
  expect(written('=1+1')).toContain('\'=1+1')
  expect(written('+1')).toContain('\'+1')
  expect(written('-1')).toContain('\'-1')
  expect(written('@sum')).toContain('\'@sum')
  expect(written('\tcmd')).toContain('\'\tcmd')
  expect(written('\rcmd')).toContain('"\'\rcmd"')
  expect(written('=a,b')).toContain('"\'=a,b"')
  expect(written('Cedar House')).toContain('Cedar House')
  expect(written('Cedar House')).not.toContain('\'Cedar House')
  expect(readLocationReviewRows(writeLocationReviewRows('abc', [row('=1+1')]))?.rows[0]?.name).toBe('\'=1+1')
})
