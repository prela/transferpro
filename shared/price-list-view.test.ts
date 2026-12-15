import { expect, it } from 'vitest'
import { compareCatalogName, priceListFailureKey, priceRowLines, zoneALocationLeaves } from './price-list-view'

const zones = [
  { id: 'zone-air', name: 'Aerodrom', locationIds: ['loc-start'] },
  { id: 'zone-town', name: 'Grad', locationIds: ['loc-end'] },
] as const

it('orders catalog names in Croatian, ignoring case only for the first key', () => {
  expect(['Kombi', 'Čamac', 'Bus'].sort(compareCatalogName)).toEqual(['Bus', 'Čamac', 'Kombi'])
  expect(compareCatalogName('čamac', 'Čamac')).toBeLessThan(0)
  expect(compareCatalogName('karavan', 'Karavan')).toBeLessThan(0)
})

it('names the zone a location leaves, and stays quiet when it does not leave one', () => {
  expect(zoneALocationLeaves(zones, 'loc-start', 'zone-town')).toEqual({ id: 'zone-air', name: 'Aerodrom' })
  expect(zoneALocationLeaves(zones, 'loc-start', 'zone-air')).toBeNull()
  expect(zoneALocationLeaves(zones, 'loc-new', 'zone-town')).toBeNull()
})

it('lists price rows by zone pair and class, with the amount in the given currency', () => {
  const lines = priceRowLines([
    {
      id: 'row-van',
      fromZoneId: 'zone-town',
      toZoneId: 'zone-air',
      vehicleClassId: 'class-van',
      amount: '12.50',
      currency: 'EUR',
      archivedAt: null,
    },
    {
      id: 'row-car',
      fromZoneId: 'zone-air',
      toZoneId: 'zone-town',
      vehicleClassId: 'class-car',
      amount: '40.00',
      currency: 'EUR',
      archivedAt: '2026-12-15T00:00:00.000Z',
    },
    {
      id: 'row-same',
      fromZoneId: 'zone-air',
      toZoneId: 'zone-air',
      vehicleClassId: 'class-car',
      amount: '8.00',
      currency: 'EUR',
      archivedAt: null,
    },
  ], zones, [
    { id: 'class-van', name: 'Kombi' },
    { id: 'class-car', name: 'Karavan' },
  ], 'EUR')

  expect(lines.map(line => [line.fromZoneName, line.toZoneName, line.className, line.amountLabel, line.archivedAt !== null])).toEqual([
    ['Aerodrom', 'Aerodrom', 'Karavan', '8.00 EUR', false],
    ['Aerodrom', 'Grad', 'Karavan', '40.00 EUR', true],
    ['Grad', 'Aerodrom', 'Kombi', '12.50 EUR', false],
  ])
  expect(lines[0]?.id).toBe('row-same')
})

it('keeps a missing zone or class name off the row instead of showing an id', () => {
  const [line] = priceRowLines([
    {
      id: 'row-gone',
      fromZoneId: 'missing-from',
      toZoneId: 'missing-to',
      vehicleClassId: 'missing-class',
      amount: '1.00',
      currency: 'EUR',
      archivedAt: null,
    },
  ], [], [], 'EUR')
  expect(line).toMatchObject({ fromZoneName: '', toZoneName: '', className: '', amountLabel: '1.00 EUR' })
})

it('maps a price-list failure to a fixed message key', () => {
  expect(priceListFailureKey(403, undefined, 'save')).toBe('priceList.forbidden')
  expect(priceListFailureKey(409, 'vehicle_class_name_taken', 'save')).toBe('priceList.classNameTaken')
  expect(priceListFailureKey(409, 'price_zone_name_taken', 'save')).toBe('priceList.zoneNameTaken')
  expect(priceListFailureKey(409, 'location_in_zone', 'save')).toBe('priceList.locationInZone')
  expect(priceListFailureKey(409, 'price_row_exists', 'save')).toBe('priceList.rowExists')
  expect(priceListFailureKey(409, 'price_row_archived', 'save')).toBe('priceList.rowArchived')
  expect(priceListFailureKey(400, undefined, 'save')).toBe('priceList.rejected')
  expect(priceListFailureKey(401, undefined, 'load')).toBe('priceList.signedOut')
  expect(priceListFailureKey(404, undefined, 'save')).toBe('priceList.notFound')
  expect(priceListFailureKey(500, undefined, 'load')).toBe('priceList.loadFailed')
  expect(priceListFailureKey(500, undefined, 'save')).toBe('priceList.saveFailed')
  expect(priceListFailureKey(409, 'tenant_changed', 'save')).toBe('priceList.saveFailed')
})
