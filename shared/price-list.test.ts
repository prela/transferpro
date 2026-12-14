import { expect, it } from 'vitest'
import { parseChangePriceRowAmount, parseCreatePriceRow, parseCreateVehicleClass, parsePriceLookupQuery, PriceListInputError } from './price-list'

const zone = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const estate = '33333333-3333-4333-8333-333333333333'

it('trims a class name and refuses a blank, a long name, or an unknown key', () => {
  expect(parseCreateVehicleClass({ name: '  Estate car  ' })).toEqual({ name: 'Estate car' })
  expect(() => parseCreateVehicleClass({ name: '   ' })).toThrow(PriceListInputError)
  expect(() => parseCreateVehicleClass({ name: 'n'.repeat(201) })).toThrow(PriceListInputError)
  expect(() => parseCreateVehicleClass({ name: 'Estate', seatCount: 4 })).toThrow(PriceListInputError)
})

it('accepts an amount above 0 with two places, and refuses zero, a float, or an extra key', () => {
  expect(parseChangePriceRowAmount({ amount: ' 40.00 ' })).toEqual({ amount: '40.00' })
  expect(parseChangePriceRowAmount({ amount: '0.01' })).toEqual({ amount: '0.01' })
  expect(() => parseChangePriceRowAmount({ amount: '0.00' })).toThrow(PriceListInputError)
  expect(() => parseChangePriceRowAmount({ amount: '40' })).toThrow(PriceListInputError)
  expect(() => parseChangePriceRowAmount({ amount: '40.001' })).toThrow(PriceListInputError)
  expect(() => parseChangePriceRowAmount({ amount: '40.00', currency: 'USD' })).toThrow(PriceListInputError)
  expect(parseCreatePriceRow({
    fromZoneId: zone,
    toZoneId: zone,
    vehicleClassId: estate,
    amount: '15.00',
  })).toEqual({ fromZoneId: zone, toZoneId: zone, vehicleClassId: estate, amount: '15.00' })
})

it('reads a lookup query, treats a missing class as none, and refuses a blank class', () => {
  expect(parsePriceLookupQuery({ startLocationId: zone, endLocationId: other })).toEqual({
    startLocationId: zone,
    endLocationId: other,
    vehicleClassId: null,
  })
  expect(parsePriceLookupQuery({
    startLocationId: zone,
    endLocationId: other,
    vehicleClassId: estate,
  }).vehicleClassId).toBe(estate)
  expect(() => parsePriceLookupQuery({ startLocationId: zone, endLocationId: other, vehicleClassId: '' })).toThrow(PriceListInputError)
  expect(() => parsePriceLookupQuery({ startLocationId: zone, endLocationId: other, amount: '40.00' })).toThrow(PriceListInputError)
})
