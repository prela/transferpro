import { expect, it } from 'vitest'
import { catalogSearchMatches } from './catalog-query'

it('keeps every row for a blank query and matches a folded substring of any field', () => {
  const fields = ['Hotel Velen', 'Hotel', 'Ulica Primjera 12', '']
  expect(catalogSearchMatches('  ', fields)).toBe(true)
  expect(catalogSearchMatches('', fields)).toBe(true)
  expect(catalogSearchMatches('velen', fields)).toBe(true)
  expect(catalogSearchMatches('PRIMJERA', fields)).toBe(true)
  expect(catalogSearchMatches('brčici', ['Zračna luka', 'Aerodrom', 'Dobrota bb, Brčici', 'ZZZ'])).toBe(true)
  expect(catalogSearchMatches('zzz', ['Zračna luka', 'Aerodrom', 'Dobrota bb, Brčici', 'ZZZ'])).toBe(true)
  expect(catalogSearchMatches('agencija', fields)).toBe(false)
})
