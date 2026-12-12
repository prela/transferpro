import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readAirportConfig } from './airport-config'
import { LegacyImportArgsError } from './args'

/**
 * Seam: the airports file the operator keeps outside the checkout.
 * The labels here are invented.
 */

const outside = mkdtempSync(join(tmpdir(), 'legacy-import-642-config-'))

function written(body: string, name = 'airports.json'): string {
  const file = join(outside, name)
  writeFileSync(file, body)
  return file
}

it('reads one airport and uppercases the IATA code', () => {
  const file = written(JSON.stringify({ iata: ' nth ', spellings: [' North Field ', 'West Strip'] }))
  expect(readAirportConfig(file)).toEqual({
    iata: 'NTH',
    spellings: ['North Field', 'West Strip'],
  })
})

it('reads a file a spreadsheet saved with a BOM', () => {
  const file = written(`\uFEFF${JSON.stringify({ iata: 'NTH', spellings: ['North Field'] })}`)
  expect(readAirportConfig(file).iata).toBe('NTH')
})

it('refuses a file inside the checkout without repeating the path', () => {
  const secret = 'west-strip-secret'
  try {
    readAirportConfig(join(process.cwd(), `${secret}.json`))
    expect.fail('a checkout path was accepted')
  }
  catch (error) {
    expect(error).toBeInstanceOf(LegacyImportArgsError)
    expect((error as Error).message).toBe('The airports file must be outside the checkout.')
    expect((error as Error).message).not.toContain(secret)
  }
})

it('refuses a missing file without repeating the path', () => {
  const secret = 'west-strip-secret'
  try {
    readAirportConfig(join(outside, `${secret}.json`))
    expect.fail('a missing file was accepted')
  }
  catch (error) {
    expect(error).toBeInstanceOf(LegacyImportArgsError)
    expect((error as Error).message).toBe('The airports file cannot be read.')
    expect((error as Error).message).not.toContain(secret)
  }
})

it('refuses an unusable file without repeating a spelling', () => {
  const secret = 'West Strip Secret'
  const bodies = [
    '{',
    JSON.stringify({ iata: 'NO', spellings: [secret] }),
    JSON.stringify({ iata: 'NTH', spellings: [] }),
    JSON.stringify({ iata: 'NTH', spellings: ['   '] }),
    JSON.stringify({ iata: 'NTH', spellings: ['!!!'] }),
    JSON.stringify({ iata: 'NTH', spellings: [secret], note: 'keep me' }),
    JSON.stringify({ spellings: [secret] }),
  ]
  for (const body of bodies) {
    try {
      readAirportConfig(written(body))
      expect.fail('an unusable file was accepted')
    }
    catch (error) {
      expect(error).toBeInstanceOf(LegacyImportArgsError)
      expect((error as Error).message).toBe('The airports file is not valid.')
      expect((error as Error).message).not.toContain(secret)
      expect((error as Error).message).not.toContain('NO')
    }
  }
})
