import type { AuditFact, PriceRow, PriceZone, VehicleClass } from '../../../../shared'
import type { PriceLookupRow } from '../domain/lookup'
import type { PriceListActor, PriceListDeps, PriceListStore } from './ports'
import { expect, it } from 'vitest'
import { PriceListConflictError, PriceListForbiddenError, PriceListNotFoundError } from '../domain/errors'
import { addPriceZoneLocation, archivePriceRow, archiveVehicleClass, changePriceRowAmount, createPriceRow, createPriceZone, createVehicleClass, listPriceRows, listPriceZones, listVehicleClasses, lookupPrice, movePriceZoneLocation, removePriceZoneLocation, renamePriceZone, renameVehicleClass } from './service'

const classId = '33333333-3333-4333-8333-333333333333'
const zoneA = '11111111-1111-4111-8111-111111111111'
const zoneB = '22222222-2222-4222-8222-222222222222'
const locationId = '55555555-5555-4555-8555-555555555555'
const rowId = '66666666-6666-4666-8666-666666666666'
const startLocation = '77777777-7777-4777-8777-777777777777'
const endLocation = '88888888-8888-4888-8888-888888888888'

const admin: PriceListActor = { role: 'admin' }
const dispatcher: PriceListActor = { role: 'dispatcher' }
const driver: PriceListActor = { role: 'driver' }

function vehicleClass(overrides: Partial<VehicleClass> = {}): VehicleClass {
  return { id: classId, name: 'Estate car', archivedAt: null, ...overrides }
}

function zone(id: string, name: string, locationIds: string[] = []): PriceZone {
  return { id, name, locationIds }
}

function priceRow(overrides: Partial<PriceRow> = {}): PriceRow {
  return {
    id: rowId,
    fromZoneId: zoneA,
    toZoneId: zoneB,
    vehicleClassId: classId,
    amount: '40.00',
    currency: 'EUR',
    archivedAt: null,
    ...overrides,
  }
}

function harness(overrides: Partial<PriceListStore> = {}) {
  const facts: AuditFact[] = []
  const store = new Proxy({} as PriceListStore, {
    get(_target, prop) {
      const stub = overrides[prop as keyof PriceListStore]
      if (stub)
        return stub
      return () => {
        throw new Error(`store.${String(prop)} was not stubbed`)
      }
    },
  })
  const deps: PriceListDeps = {
    store,
    audit: { append: async (fact) => { facts.push(fact) } },
    now: () => new Date('2026-12-14T12:00:00.000Z'),
  }
  return { facts, deps }
}

it('refuses a driver and a dispatcher on every write, and a driver on every read', async () => {
  const { deps } = harness()
  const writes = [
    () => createVehicleClass(dispatcher, deps, { name: 'Estate car' }),
    () => renameVehicleClass(driver, deps, classId, { name: 'Van' }),
    () => archiveVehicleClass(dispatcher, deps, classId),
    () => createPriceZone(driver, deps, { name: 'Airport' }),
    () => renamePriceZone(dispatcher, deps, zoneA, { name: 'Town' }),
    () => addPriceZoneLocation(driver, deps, zoneA, { locationId }),
    () => movePriceZoneLocation(dispatcher, deps, zoneA, locationId, { zoneId: zoneB }),
    () => removePriceZoneLocation(driver, deps, zoneA, locationId),
    () => createPriceRow(dispatcher, deps, { fromZoneId: zoneA, toZoneId: zoneB, vehicleClassId: classId, amount: '40.00' }),
    () => changePriceRowAmount(driver, deps, rowId, { amount: '41.00' }),
    () => archivePriceRow(dispatcher, deps, rowId),
  ]
  for (const write of writes)
    await expect(write()).rejects.toBeInstanceOf(PriceListForbiddenError)

  await expect(listVehicleClasses(driver, deps, false)).rejects.toBeInstanceOf(PriceListForbiddenError)
  await expect(listPriceZones(driver, deps)).rejects.toBeInstanceOf(PriceListForbiddenError)
  await expect(listPriceRows(driver, deps, false)).rejects.toBeInstanceOf(PriceListForbiddenError)
  await expect(lookupPrice(driver, deps, {
    startLocationId: startLocation,
    endLocationId: endLocation,
    vehicleClassId: null,
  })).rejects.toBeInstanceOf(PriceListForbiddenError)
})

it('creates, renames, and archives a vehicle class, and skips a no-op', async () => {
  const created = vehicleClass()
  const renamed = vehicleClass({ name: 'Premium van' })
  const archived = vehicleClass({ archivedAt: '2026-12-14T12:00:00.000Z' })
  const creating = harness({
    activeClassNameTaken: async () => false,
    insertClass: async () => created,
  })
  expect(await createVehicleClass(admin, creating.deps, { name: 'Estate car' })).toEqual(created)
  expect(creating.facts).toEqual([{
    action: 'vehicle_class.created',
    subjectUserId: null,
    data: { vehicleClassId: classId, fields: ['name'] },
  }])

  const taken = harness({ activeClassNameTaken: async () => true })
  await expect(createVehicleClass(admin, taken.deps, { name: 'estate car' })).rejects.toMatchObject({ code: 'vehicle_class_name_taken' })
  expect(taken.facts).toEqual([])

  const same = harness({ lockClass: async () => created })
  expect(await renameVehicleClass(admin, same.deps, classId, { name: 'Estate car' })).toEqual(created)
  expect(same.facts).toEqual([])

  const renaming = harness({
    lockClass: async () => created,
    activeClassNameTaken: async () => false,
    updateClassName: async () => renamed,
  })
  expect(await renameVehicleClass(admin, renaming.deps, classId, { name: 'Premium van' })).toEqual(renamed)
  expect(renaming.facts[0]?.action).toBe('vehicle_class.renamed')
  expect(renaming.facts[0]?.data).not.toHaveProperty('name')

  const missing = harness({ lockClass: async () => null })
  await expect(renameVehicleClass(admin, missing.deps, classId, { name: 'Van' })).rejects.toBeInstanceOf(PriceListNotFoundError)

  const clash = harness({
    lockClass: async () => created,
    activeClassNameTaken: async () => true,
  })
  await expect(renameVehicleClass(admin, clash.deps, classId, { name: 'Van' })).rejects.toBeInstanceOf(PriceListConflictError)

  const archiving = harness({
    lockClass: async () => created,
    archiveClass: async () => archived,
  })
  expect(await archiveVehicleClass(admin, archiving.deps, classId)).toEqual(archived)
  expect(archiving.facts).toEqual([{
    action: 'vehicle_class.archived',
    subjectUserId: null,
    data: { vehicleClassId: classId },
  }])

  const again = harness({ lockClass: async () => archived })
  expect(await archiveVehicleClass(admin, again.deps, classId)).toEqual(archived)
  expect(again.facts).toEqual([])
  await expect(archiveVehicleClass(admin, harness({ lockClass: async () => null }).deps, classId)).rejects.toBeInstanceOf(PriceListNotFoundError)
})

it('lets a dispatcher list classes and hides nothing the store already filtered', async () => {
  const rows = [vehicleClass()]
  const { deps } = harness({ listClasses: async include => include ? rows : rows })
  expect(await listVehicleClasses(dispatcher, deps, false)).toEqual(rows)
})

it('creates and renames a price zone', async () => {
  const created = zone(zoneA, 'Airport')
  const creating = harness({
    zoneNameTaken: async () => false,
    insertZone: async () => created,
  })
  expect(await createPriceZone(admin, creating.deps, { name: 'Airport' })).toEqual(created)
  expect(creating.facts[0]).toMatchObject({
    action: 'price_zone.created',
    data: { priceZoneId: zoneA, fields: ['name'] },
  })
  expect(JSON.stringify(creating.facts)).not.toContain('Airport')

  await expect(createPriceZone(admin, harness({ zoneNameTaken: async () => true }).deps, { name: 'Airport' }))
    .rejects
    .toMatchObject({ code: 'price_zone_name_taken' })

  const same = harness({ lockZone: async () => created })
  expect(await renamePriceZone(admin, same.deps, zoneA, { name: 'Airport' })).toEqual(created)
  expect(same.facts).toEqual([])

  const renamed = zone(zoneA, 'Airport zone')
  const renaming = harness({
    lockZone: async () => created,
    zoneNameTaken: async () => false,
    updateZoneName: async () => renamed,
  })
  expect(await renamePriceZone(admin, renaming.deps, zoneA, { name: 'Airport zone' })).toEqual(renamed)
  expect(renaming.facts[0]?.action).toBe('price_zone.renamed')

  await expect(renamePriceZone(admin, harness({ lockZone: async () => null }).deps, zoneA, { name: 'Town' }))
    .rejects
    .toBeInstanceOf(PriceListNotFoundError)
  await expect(renamePriceZone(admin, harness({
    lockZone: async () => created,
    zoneNameTaken: async () => true,
  }).deps, zoneA, { name: 'Town' })).rejects.toBeInstanceOf(PriceListConflictError)
})

it('adds, moves, and removes a Location, and records ids only', async () => {
  const airport = zone(zoneA, 'Airport')
  const town = zone(zoneB, 'Town', [locationId])
  const withLocation = zone(zoneA, 'Airport', [locationId])

  const adding = harness({
    lockZone: async () => airport,
    lockMembership: async () => null,
    insertMembership: async () => undefined,
    findZone: async () => withLocation,
  })
  expect(await addPriceZoneLocation(admin, adding.deps, zoneA, { locationId })).toEqual(withLocation)
  expect(adding.facts).toEqual([{
    action: 'price_zone.location_added',
    subjectUserId: null,
    data: { priceZoneId: zoneA, locationId },
  }])

  const already = harness({
    lockZone: async () => withLocation,
    lockMembership: async () => ({ zoneId: zoneA }),
  })
  expect(await addPriceZoneLocation(admin, already.deps, zoneA, { locationId })).toEqual(withLocation)
  expect(already.facts).toEqual([])

  await expect(addPriceZoneLocation(admin, harness({
    lockZone: async () => airport,
    lockMembership: async () => ({ zoneId: zoneB }),
  }).deps, zoneA, { locationId })).rejects.toMatchObject({ code: 'location_in_zone' })

  await expect(addPriceZoneLocation(admin, harness({ lockZone: async () => null }).deps, zoneA, { locationId }))
    .rejects
    .toBeInstanceOf(PriceListNotFoundError)

  const moving = harness({
    lockZone: async () => town,
    lockMembership: async () => ({ zoneId: zoneA }),
    updateMembership: async () => undefined,
    findZone: async () => town,
  })
  expect(await movePriceZoneLocation(admin, moving.deps, zoneA, locationId, { zoneId: zoneB })).toEqual(town)
  expect(moving.facts.map(fact => fact.action)).toEqual(['price_zone.location_removed', 'price_zone.location_added'])
  expect(JSON.stringify(moving.facts)).not.toContain('Airport')
  expect(JSON.stringify(moving.facts)).not.toContain('Town')

  const staying = harness({
    lockZone: async () => airport,
    lockMembership: async () => ({ zoneId: zoneA }),
  })
  expect(await movePriceZoneLocation(admin, staying.deps, zoneA, locationId, { zoneId: zoneA })).toEqual(airport)
  expect(staying.facts).toEqual([])

  await expect(movePriceZoneLocation(admin, harness({ lockZone: async () => null }).deps, zoneA, locationId, { zoneId: zoneB }))
    .rejects
    .toBeInstanceOf(PriceListNotFoundError)
  await expect(movePriceZoneLocation(admin, harness({
    lockZone: async () => town,
    lockMembership: async () => null,
  }).deps, zoneA, locationId, { zoneId: zoneB })).rejects.toBeInstanceOf(PriceListNotFoundError)
  await expect(movePriceZoneLocation(admin, harness({
    lockZone: async () => town,
    lockMembership: async () => ({ zoneId: zoneB }),
  }).deps, zoneA, locationId, { zoneId: zoneB })).rejects.toBeInstanceOf(PriceListNotFoundError)

  const emptied = zone(zoneA, 'Airport', [])
  const removing = harness({
    lockZone: async () => airport,
    lockMembership: async () => ({ zoneId: zoneA }),
    deleteMembership: async () => undefined,
    findZone: async () => emptied,
  })
  expect(await removePriceZoneLocation(admin, removing.deps, zoneA, locationId)).toEqual(emptied)
  expect(removing.facts[0]?.action).toBe('price_zone.location_removed')

  await expect(removePriceZoneLocation(admin, harness({ lockZone: async () => null }).deps, zoneA, locationId))
    .rejects
    .toBeInstanceOf(PriceListNotFoundError)
  await expect(removePriceZoneLocation(admin, harness({
    lockZone: async () => airport,
    lockMembership: async () => ({ zoneId: zoneB }),
  }).deps, zoneA, locationId)).rejects.toBeInstanceOf(PriceListNotFoundError)

  await expect(addPriceZoneLocation(admin, harness({
    lockZone: async () => airport,
    lockMembership: async () => null,
    insertMembership: async () => undefined,
    findZone: async () => null,
  }).deps, zoneA, { locationId })).rejects.toBeInstanceOf(PriceListNotFoundError)
})

it('creates a row from a zone to itself, changes the amount, and archives it', async () => {
  const created = priceRow({ fromZoneId: zoneA, toZoneId: zoneA, amount: '15.00' })
  const creating = harness({
    lockZone: async () => zone(zoneA, 'Airport'),
    lockClass: async () => vehicleClass({ archivedAt: '2026-01-01T00:00:00.000Z' }),
    findActiveRow: async () => null,
    insertRow: async () => created,
  })
  expect(await createPriceRow(admin, creating.deps, {
    fromZoneId: zoneA,
    toZoneId: zoneA,
    vehicleClassId: classId,
    amount: '15.00',
  })).toEqual(created)
  expect(creating.facts[0]).toMatchObject({
    action: 'price_row.created',
    data: {
      priceRowId: rowId,
      fields: ['fromZoneId', 'toZoneId', 'vehicleClassId', 'amount', 'currency'],
    },
  })
  expect(JSON.stringify(creating.facts)).not.toContain('15.00')

  await expect(createPriceRow(admin, harness({
    lockZone: async () => null,
  }).deps, { fromZoneId: zoneA, toZoneId: zoneB, vehicleClassId: classId, amount: '40.00' }))
    .rejects
    .toBeInstanceOf(PriceListNotFoundError)

  await expect(createPriceRow(admin, harness({
    lockZone: async () => zone(zoneA, 'Airport'),
    lockClass: async () => null,
  }).deps, { fromZoneId: zoneA, toZoneId: zoneA, vehicleClassId: classId, amount: '40.00' }))
    .rejects
    .toBeInstanceOf(PriceListNotFoundError)

  await expect(createPriceRow(admin, harness({
    lockZone: async () => zone(zoneA, 'Airport'),
    lockClass: async () => vehicleClass(),
    findActiveRow: async () => priceRow(),
  }).deps, { fromZoneId: zoneA, toZoneId: zoneB, vehicleClassId: classId, amount: '40.00' }))
    .rejects
    .toMatchObject({ code: 'price_row_exists' })

  const current = priceRow()
  const same = harness({ lockRow: async () => current })
  expect(await changePriceRowAmount(admin, same.deps, rowId, { amount: '40.00' })).toEqual(current)
  expect(same.facts).toEqual([])

  const changed = priceRow({ amount: '41.00' })
  const changing = harness({
    lockRow: async () => current,
    updateRowAmount: async () => changed,
  })
  expect(await changePriceRowAmount(admin, changing.deps, rowId, { amount: '41.00' })).toEqual(changed)
  expect(changing.facts[0]).toMatchObject({
    action: 'price_row.changed',
    data: { priceRowId: rowId, fields: ['amount'] },
  })
  expect(JSON.stringify(changing.facts)).not.toContain('41.00')

  await expect(changePriceRowAmount(admin, harness({ lockRow: async () => null }).deps, rowId, { amount: '41.00' }))
    .rejects
    .toBeInstanceOf(PriceListNotFoundError)
  await expect(changePriceRowAmount(admin, harness({
    lockRow: async () => priceRow({ archivedAt: '2026-12-01T00:00:00.000Z' }),
  }).deps, rowId, { amount: '41.00' })).rejects.toMatchObject({ code: 'price_row_archived' })

  const archived = priceRow({ archivedAt: '2026-12-14T12:00:00.000Z' })
  const archiving = harness({
    lockRow: async () => current,
    archiveRow: async () => archived,
  })
  expect(await archivePriceRow(admin, archiving.deps, rowId)).toEqual(archived)
  expect(archiving.facts[0]?.action).toBe('price_row.archived')
  expect(await archivePriceRow(admin, harness({ lockRow: async () => archived }).deps, rowId)).toEqual(archived)
  await expect(archivePriceRow(admin, harness({ lockRow: async () => null }).deps, rowId)).rejects.toBeInstanceOf(PriceListNotFoundError)

  const listed = [current]
  expect(await listPriceRows(dispatcher, harness({ listRows: async () => listed }).deps, true)).toEqual(listed)
  expect(await listPriceZones(admin, harness({ listZones: async () => [zone(zoneA, 'Airport')] }).deps)).toEqual([zone(zoneA, 'Airport')])
})

it('looks up a direct price, a missing zone, an archived class, and a class that was not chosen', async () => {
  const direct: PriceLookupRow = {
    fromZoneId: zoneA,
    toZoneId: zoneB,
    vehicleClassId: classId,
    amount: '40.00',
    currency: 'EUR',
    archived: false,
  }
  const priced = harness({
    zonesOfLocations: async () => new Map([[startLocation, zoneA], [endLocation, zoneB]]),
    findClass: async () => vehicleClass(),
    rowsForClass: async () => [direct],
  })
  expect(await lookupPrice(dispatcher, priced.deps, {
    startLocationId: startLocation,
    endLocationId: endLocation,
    vehicleClassId: classId,
  })).toMatchObject({ amount: '40.00', direction: 'direct', reason: null })

  const noZone = harness({
    zonesOfLocations: async () => new Map([[endLocation, zoneB]]),
    findClass: async () => vehicleClass(),
    rowsForClass: async () => [direct],
  })
  expect((await lookupPrice(admin, noZone.deps, {
    startLocationId: startLocation,
    endLocationId: endLocation,
    vehicleClassId: classId,
  })).reason).toBe('start_without_zone')

  let rowsAsked = false
  const archivedClass = harness({
    zonesOfLocations: async () => new Map([[startLocation, zoneA], [endLocation, zoneB]]),
    findClass: async () => vehicleClass({ archivedAt: '2026-01-01T00:00:00.000Z' }),
    rowsForClass: async () => {
      rowsAsked = true
      return [direct]
    },
  })
  expect((await lookupPrice(dispatcher, archivedClass.deps, {
    startLocationId: startLocation,
    endLocationId: endLocation,
    vehicleClassId: classId,
  })).reason).toBe('no_row')
  expect(rowsAsked).toBe(false)

  const none = harness({
    zonesOfLocations: async () => new Map([[startLocation, zoneA], [endLocation, zoneB]]),
  })
  expect((await lookupPrice(dispatcher, none.deps, {
    startLocationId: startLocation,
    endLocationId: endLocation,
    vehicleClassId: null,
  })).reason).toBe('no_class')

  const missing = harness({
    zonesOfLocations: async () => new Map([[startLocation, zoneA], [endLocation, zoneA]]),
    findClass: async () => null,
  })
  expect((await lookupPrice(dispatcher, missing.deps, {
    startLocationId: startLocation,
    endLocationId: endLocation,
    vehicleClassId: classId,
  })).reason).toBe('no_row')
})
