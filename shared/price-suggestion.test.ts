import type { PriceLookup } from './price-list'
import { expect, it } from 'vitest'
import { PRICE_LOOKUP_REASONS } from './price-list'
import { priceAfterApply, priceSuggestionView } from './price-suggestion'

const startZone = '11111111-1111-4111-8111-111111111111'
const endZone = '22222222-2222-4222-8222-222222222222'
const estate = '33333333-3333-4333-8333-333333333333'

const zones = [
  { id: startZone, name: 'Zona polaska' },
  { id: endZone, name: 'Zona hotela' },
]
const classes = [{ id: estate, name: 'Karavan' }]

function hit(direction: 'direct' | 'reverse', amount = '80.00'): PriceLookup {
  return {
    amount,
    currency: 'EUR',
    direction,
    reason: null,
    startZoneId: startZone,
    endZoneId: endZone,
  }
}

it('offers one vehicle\'s amount and names the reverse row, and leaves the price field alone until apply', () => {
  const view = priceSuggestionView({
    extraVehicle: false,
    priceLocked: false,
    lookup: hit('reverse'),
    vehicleClassId: estate,
    zones,
    classes,
  })
  expect(view).toEqual({
    kind: 'hit',
    amount: '80.00',
    currency: 'EUR',
    startZoneName: 'Zona polaska',
    endZoneName: 'Zona hotela',
    className: 'Karavan',
    direction: 'reverse',
    canApply: true,
  })
  expect(priceAfterApply('', view, amount => amount.replace('.', ','))).toBe('80,00')
  expect(priceAfterApply('18', view, () => '80,00')).toBe('80,00')
})

it('keeps a typed price when nothing is offered, when the list has no price, and when an invoice locks the price', () => {
  const hidden = priceSuggestionView({
    extraVehicle: true,
    priceLocked: false,
    lookup: hit('direct'),
    vehicleClassId: estate,
    zones,
    classes,
  })
  expect(hidden).toEqual({ kind: 'hidden' })
  expect(priceAfterApply('0', hidden, () => '80,00')).toBe('0')

  const missed = priceSuggestionView({
    extraVehicle: false,
    priceLocked: false,
    lookup: {
      amount: null,
      currency: null,
      direction: null,
      reason: 'both_without_zone',
      startZoneId: null,
      endZoneId: null,
    },
    vehicleClassId: estate,
    zones,
    classes,
  })
  expect(missed).toEqual({ kind: 'miss', reason: 'both_without_zone' })
  expect(priceAfterApply('18', missed, () => '80,00')).toBe('18')

  const locked = priceSuggestionView({
    extraVehicle: false,
    priceLocked: true,
    lookup: hit('direct', '40.00'),
    vehicleClassId: estate,
    zones,
    classes,
  })
  expect(locked).toMatchObject({ kind: 'hit', amount: '40.00', direction: 'direct', canApply: false })
  expect(priceAfterApply('90,00', locked, () => '40.00')).toBe('90,00')
})

it('names every reason the price list can give, and a missing zone name stays blank', () => {
  for (const reason of PRICE_LOOKUP_REASONS) {
    const view = priceSuggestionView({
      extraVehicle: false,
      priceLocked: false,
      lookup: {
        amount: null,
        currency: null,
        direction: null,
        reason,
        startZoneId: null,
        endZoneId: null,
      },
      vehicleClassId: null,
      zones,
      classes,
    })
    expect(view).toEqual({ kind: 'miss', reason })
  }

  const unnamed = priceSuggestionView({
    extraVehicle: false,
    priceLocked: false,
    lookup: hit('direct'),
    vehicleClassId: estate,
    zones: [],
    classes: [],
  })
  expect(unnamed).toMatchObject({
    kind: 'hit',
    startZoneName: '',
    endZoneName: '',
    className: '',
  })
  expect(priceSuggestionView({
    extraVehicle: false,
    priceLocked: false,
    lookup: null,
    vehicleClassId: null,
    zones,
    classes,
  })).toEqual({ kind: 'hidden' })
})
