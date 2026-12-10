import { expect, it } from 'vitest'
import { ExportSheetsError, parseExportSheets } from './sheets'

const sheets = [
  { name: 'bookings', headers: ['column-a'], rows: [{ 'column-a': 'invented-cell' }] },
  { name: 'business-partners', headers: ['column-b'], rows: [] },
  { name: 'bookers', headers: ['column-c'], rows: [] },
]

it('accepts three named sheets of string cells', () => {
  expect(parseExportSheets(sheets)).toEqual(sheets)
})

it('rejects a sheet that is not the three named ones, without repeating a cell', () => {
  const leaked = 'Ada Example'
  const rejected = [
    [{ ...sheets[0], rows: [{ 'column-a': 1 }] }, sheets[1], sheets[2]],
    [sheets[0], { ...sheets[1], name: 'people' }, sheets[2]],
    [sheets[0], sheets[1]],
    [...sheets, { name: 'bookings', headers: [], rows: [{ 'column-a': leaked }] }],
  ]
  for (const input of rejected) {
    try {
      parseExportSheets(input)
      expect.fail('sheets were accepted')
    }
    catch (error) {
      expect(error).toBeInstanceOf(ExportSheetsError)
      expect((error as Error).message).toBe('The export sheets are not valid.')
      expect((error as Error).message).not.toContain(leaked)
    }
  }
})
