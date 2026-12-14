import type { PriceLookupClass, PriceLookupFacts, PriceLookupRow } from './lookup'
import { expect, it } from 'vitest'
import { resolvePrice } from './lookup'

const airport = '11111111-1111-4111-8111-111111111111'
const town = '22222222-2222-4222-8222-222222222222'
const estate = '33333333-3333-4333-8333-333333333333'
const van = '44444444-4444-4444-8444-444444444444'

function row(overrides: Partial<PriceLookupRow> & Pick<PriceLookupRow, 'fromZoneId' | 'toZoneId' | 'amount'>): PriceLookupRow {
  return {
    vehicleClassId: estate,
    currency: 'EUR',
    archived: false,
    ...overrides,
  }
}

function facts(overrides: Partial<PriceLookupFacts> = {}): PriceLookupFacts {
  return {
    startZoneId: airport,
    endZoneId: town,
    vehicleClass: { kind: 'active', id: estate },
    rows: [],
    ...overrides,
  }
}

function active(id: string): PriceLookupClass {
  return { kind: 'active', id }
}

it('has no price when the start Location has no zone, and names that end', () => {
  const result = resolvePrice(facts({
    startZoneId: null,
    vehicleClass: { kind: 'none' },
    rows: [row({ fromZoneId: airport, toZoneId: town, amount: '40.00' })],
  }))
  expect(result).toEqual({
    amount: null,
    currency: null,
    direction: null,
    reason: 'start_without_zone',
    startZoneId: null,
    endZoneId: town,
  })
})

it('has no price when the end Location has no zone', () => {
  expect(resolvePrice(facts({ endZoneId: null })).reason).toBe('end_without_zone')
})

it('has no price when neither Location has a zone, and says both', () => {
  const result = resolvePrice(facts({ startZoneId: null, endZoneId: null, vehicleClass: { kind: 'none' } }))
  expect(result.reason).toBe('both_without_zone')
  expect(result.startZoneId).toBeNull()
  expect(result.endZoneId).toBeNull()
})

it('has no price when no class is chosen, even when a row would match', () => {
  const result = resolvePrice(facts({
    vehicleClass: { kind: 'none' },
    rows: [row({ fromZoneId: airport, toZoneId: town, amount: '40.00' })],
  }))
  expect(result.reason).toBe('no_class')
  expect(result.amount).toBeNull()
})

it('uses the active direct row and ignores a different reverse amount', () => {
  const result = resolvePrice(facts({
    rows: [
      row({ fromZoneId: town, toZoneId: airport, amount: '55.00' }),
      row({ fromZoneId: airport, toZoneId: town, amount: '40.00' }),
    ],
  }))
  expect(result).toMatchObject({ amount: '40.00', currency: 'EUR', direction: 'direct', reason: null })
})

it('uses the reverse row when the direct direction has none, and says so', () => {
  const result = resolvePrice(facts({
    rows: [row({ fromZoneId: town, toZoneId: airport, amount: '40.00' })],
  }))
  expect(result).toMatchObject({
    amount: '40.00',
    direction: 'reverse',
    reason: null,
    startZoneId: airport,
    endZoneId: town,
  })
})

it('prices a zone to itself as a direct row', () => {
  const result = resolvePrice(facts({
    startZoneId: airport,
    endZoneId: airport,
    rows: [row({ fromZoneId: airport, toZoneId: airport, amount: '15.00' })],
  }))
  expect(result).toMatchObject({ amount: '15.00', direction: 'direct', reason: null })
})

it('skips an archived direct row and uses the active reverse row', () => {
  const result = resolvePrice(facts({
    rows: [
      row({ fromZoneId: airport, toZoneId: town, amount: '40.00', archived: true }),
      row({ fromZoneId: town, toZoneId: airport, amount: '55.00' }),
    ],
  }))
  expect(result).toMatchObject({ amount: '55.00', direction: 'reverse' })
})

it('has no price when the only rows are archived', () => {
  const result = resolvePrice(facts({
    rows: [
      row({ fromZoneId: airport, toZoneId: town, amount: '40.00', archived: true }),
      row({ fromZoneId: town, toZoneId: airport, amount: '55.00', archived: true }),
    ],
  }))
  expect(result.reason).toBe('no_row')
  expect(result.amount).toBeNull()
})

it('does not suggest an archived class, even when an active row matches', () => {
  const result = resolvePrice(facts({
    vehicleClass: { kind: 'archived', id: estate },
    rows: [row({ fromZoneId: airport, toZoneId: town, amount: '40.00' })],
  }))
  expect(result).toMatchObject({ amount: null, reason: 'no_row', direction: null })
})

it('has no price when the class id is not in this Tenant', () => {
  expect(resolvePrice(facts({
    vehicleClass: { kind: 'missing' },
    rows: [row({ fromZoneId: airport, toZoneId: town, amount: '40.00' })],
  })).reason).toBe('no_row')
})

it('ignores a row for another class', () => {
  const result = resolvePrice(facts({
    vehicleClass: active(estate),
    rows: [row({ fromZoneId: airport, toZoneId: town, amount: '90.00', vehicleClassId: van })],
  }))
  expect(result.reason).toBe('no_row')
})

it('checks the missing zone before the missing class', () => {
  expect(resolvePrice(facts({
    startZoneId: null,
    vehicleClass: { kind: 'none' },
  })).reason).toBe('start_without_zone')
})
