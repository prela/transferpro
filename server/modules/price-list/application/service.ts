import type { PriceLookupQuery, PriceRow, PriceZone, VehicleClass } from '../../../../shared'
import type { PriceLookupClass, PriceLookupResult } from '../domain/lookup'
import type { PriceListActor, PriceListDeps, PriceListStore } from './ports'
import { PRICE_LIST_NAME_FIELDS, PRICE_ROW_CHANGED_FIELDS, PRICE_ROW_CREATED_FIELDS } from '../../../../shared'
import { adminOnly as allowAdmin, officeOnly, TenantAccessError } from '../../tenancy'
import { PriceListConflictError, PriceListForbiddenError, PriceListNotFoundError } from '../domain/errors'
import { resolvePrice } from '../domain/lookup'

/**
 * Price-list commands (ADR-0071). An Admin writes. An Admin or a
 * Dispatcher reads, including the lookup. A Driver is refused before any
 * store call. The audit entry names ids and field names, never a name or
 * an amount. A no-op writes nothing and appends nothing.
 */

/**
 * The allow-list is the shared guard. This module still throws its own
 * forbidden error, so a Driver and an unknown role stay `PriceListForbiddenError`
 * (ADR-0071). The HTTP status is the same 403.
 */
function forbidUnless(check: () => void): void {
  try {
    check()
  }
  catch (error) {
    if (error instanceof TenantAccessError)
      throw new PriceListForbiddenError()
    throw error
  }
}

function adminOnly(actor: { role: string }): void {
  forbidUnless(() => allowAdmin(actor))
}

function officeRead(actor: { role: string }): void {
  forbidUnless(() => officeOnly(actor))
}

/**
 * One class for an office read. A Driver is refused before the store
 * call, the same way as the list (ADR-0071). A missing id is null.
 */
export async function findVehicleClass(
  actor: PriceListActor,
  store: Pick<PriceListStore, 'findClass'>,
  id: string,
): Promise<VehicleClass | null> {
  officeRead(actor)
  return store.findClass(id)
}

export async function listVehicleClasses(
  actor: PriceListActor,
  deps: PriceListDeps,
  includeArchived: boolean,
): Promise<VehicleClass[]> {
  officeRead(actor)
  return deps.store.listClasses(includeArchived)
}

export async function createVehicleClass(
  actor: PriceListActor,
  deps: PriceListDeps,
  input: { name: string },
): Promise<VehicleClass> {
  adminOnly(actor)
  if (await deps.store.activeClassNameTaken(input.name, null))
    throw new PriceListConflictError('vehicle_class_name_taken')
  const created = await deps.store.insertClass(input.name)
  await deps.audit.append({
    action: 'vehicle_class.created',
    subjectUserId: null,
    data: { vehicleClassId: created.id, fields: [...PRICE_LIST_NAME_FIELDS] },
  })
  return created
}

export async function renameVehicleClass(
  actor: PriceListActor,
  deps: PriceListDeps,
  id: string,
  input: { name: string },
): Promise<VehicleClass> {
  adminOnly(actor)
  const current = await deps.store.lockClass(id)
  if (!current)
    throw new PriceListNotFoundError()
  // Case is part of the stored name. Only an identical string is a no-op.
  // Uniqueness still ignores case among active classes.
  if (current.name === input.name)
    return current
  if (await deps.store.activeClassNameTaken(input.name, id))
    throw new PriceListConflictError('vehicle_class_name_taken')
  const renamed = await deps.store.updateClassName(id, input.name)
  await deps.audit.append({
    action: 'vehicle_class.renamed',
    subjectUserId: null,
    data: { vehicleClassId: id, fields: [...PRICE_LIST_NAME_FIELDS] },
  })
  return renamed
}

export async function archiveVehicleClass(
  actor: PriceListActor,
  deps: PriceListDeps,
  id: string,
): Promise<VehicleClass> {
  adminOnly(actor)
  const current = await deps.store.lockClass(id)
  if (!current)
    throw new PriceListNotFoundError()
  if (current.archivedAt !== null)
    return current
  const archived = await deps.store.archiveClass(id, deps.now())
  await deps.audit.append({
    action: 'vehicle_class.archived',
    subjectUserId: null,
    data: { vehicleClassId: id },
  })
  return archived
}

export async function listPriceZones(actor: PriceListActor, deps: PriceListDeps): Promise<PriceZone[]> {
  officeRead(actor)
  return deps.store.listZones()
}

export async function createPriceZone(
  actor: PriceListActor,
  deps: PriceListDeps,
  input: { name: string },
): Promise<PriceZone> {
  adminOnly(actor)
  if (await deps.store.zoneNameTaken(input.name, null))
    throw new PriceListConflictError('price_zone_name_taken')
  const created = await deps.store.insertZone(input.name)
  await deps.audit.append({
    action: 'price_zone.created',
    subjectUserId: null,
    data: { priceZoneId: created.id, fields: [...PRICE_LIST_NAME_FIELDS] },
  })
  return created
}

export async function renamePriceZone(
  actor: PriceListActor,
  deps: PriceListDeps,
  id: string,
  input: { name: string },
): Promise<PriceZone> {
  adminOnly(actor)
  const current = await deps.store.lockZone(id)
  if (!current)
    throw new PriceListNotFoundError()
  if (current.name === input.name)
    return current
  if (await deps.store.zoneNameTaken(input.name, id))
    throw new PriceListConflictError('price_zone_name_taken')
  const renamed = await deps.store.updateZoneName(id, input.name)
  await deps.audit.append({
    action: 'price_zone.renamed',
    subjectUserId: null,
    data: { priceZoneId: id, fields: [...PRICE_LIST_NAME_FIELDS] },
  })
  return renamed
}

async function zoneAfter(deps: PriceListDeps, zoneId: string): Promise<PriceZone> {
  const zone = await deps.store.findZone(zoneId)
  if (!zone)
    throw new PriceListNotFoundError()
  return zone
}

export async function addPriceZoneLocation(
  actor: PriceListActor,
  deps: PriceListDeps,
  zoneId: string,
  input: { locationId: string },
): Promise<PriceZone> {
  adminOnly(actor)
  const zone = await deps.store.lockZone(zoneId)
  if (!zone)
    throw new PriceListNotFoundError()
  const membership = await deps.store.lockMembership(input.locationId)
  if (membership?.zoneId === zoneId)
    return zone
  if (membership)
    throw new PriceListConflictError('location_in_zone')
  await deps.store.insertMembership(zoneId, input.locationId)
  await deps.audit.append({
    action: 'price_zone.location_added',
    subjectUserId: null,
    data: { priceZoneId: zoneId, locationId: input.locationId },
  })
  return zoneAfter(deps, zoneId)
}

export async function movePriceZoneLocation(
  actor: PriceListActor,
  deps: PriceListDeps,
  zoneId: string,
  locationId: string,
  input: { zoneId: string },
): Promise<PriceZone> {
  adminOnly(actor)
  const target = await deps.store.lockZone(input.zoneId)
  if (!target)
    throw new PriceListNotFoundError()
  const membership = await deps.store.lockMembership(locationId)
  // The URL names the zone the Location is in now. Another zone is not found.
  if (!membership || membership.zoneId !== zoneId)
    throw new PriceListNotFoundError()
  if (membership.zoneId === input.zoneId)
    return target
  await deps.store.updateMembership(locationId, input.zoneId)
  await deps.audit.append({
    action: 'price_zone.location_removed',
    subjectUserId: null,
    data: { priceZoneId: zoneId, locationId },
  })
  await deps.audit.append({
    action: 'price_zone.location_added',
    subjectUserId: null,
    data: { priceZoneId: input.zoneId, locationId },
  })
  return zoneAfter(deps, input.zoneId)
}

export async function removePriceZoneLocation(
  actor: PriceListActor,
  deps: PriceListDeps,
  zoneId: string,
  locationId: string,
): Promise<PriceZone> {
  adminOnly(actor)
  const zone = await deps.store.lockZone(zoneId)
  if (!zone)
    throw new PriceListNotFoundError()
  const membership = await deps.store.lockMembership(locationId)
  if (!membership || membership.zoneId !== zoneId)
    throw new PriceListNotFoundError()
  await deps.store.deleteMembership(locationId)
  await deps.audit.append({
    action: 'price_zone.location_removed',
    subjectUserId: null,
    data: { priceZoneId: zoneId, locationId },
  })
  return zoneAfter(deps, zoneId)
}

export async function listPriceRows(
  actor: PriceListActor,
  deps: PriceListDeps,
  includeArchived: boolean,
): Promise<PriceRow[]> {
  officeRead(actor)
  return deps.store.listRows(includeArchived)
}

export async function createPriceRow(
  actor: PriceListActor,
  deps: PriceListDeps,
  input: { fromZoneId: string, toZoneId: string, vehicleClassId: string, amount: string },
): Promise<PriceRow> {
  adminOnly(actor)
  // Lock the lower id first so two creates cannot wait on each other.
  // An archived class may still gain a row. The lookup will not suggest it.
  const zoneIds = [...new Set([input.fromZoneId, input.toZoneId])].sort()
  for (const zoneId of zoneIds) {
    if (!await deps.store.lockZone(zoneId))
      throw new PriceListNotFoundError()
  }
  if (!await deps.store.lockClass(input.vehicleClassId))
    throw new PriceListNotFoundError()
  if (await deps.store.findActiveRow(input.fromZoneId, input.toZoneId, input.vehicleClassId))
    throw new PriceListConflictError('price_row_exists')
  const created = await deps.store.insertRow(input)
  await deps.audit.append({
    action: 'price_row.created',
    subjectUserId: null,
    data: { priceRowId: created.id, fields: [...PRICE_ROW_CREATED_FIELDS] },
  })
  return created
}

export async function changePriceRowAmount(
  actor: PriceListActor,
  deps: PriceListDeps,
  id: string,
  input: { amount: string },
): Promise<PriceRow> {
  adminOnly(actor)
  const current = await deps.store.lockRow(id)
  if (!current)
    throw new PriceListNotFoundError()
  if (current.archivedAt !== null)
    throw new PriceListConflictError('price_row_archived')
  if (current.amount === input.amount)
    return current
  const changed = await deps.store.updateRowAmount(id, input.amount)
  await deps.audit.append({
    action: 'price_row.changed',
    subjectUserId: null,
    data: { priceRowId: id, fields: [...PRICE_ROW_CHANGED_FIELDS] },
  })
  return changed
}

export async function archivePriceRow(
  actor: PriceListActor,
  deps: PriceListDeps,
  id: string,
): Promise<PriceRow> {
  adminOnly(actor)
  const current = await deps.store.lockRow(id)
  if (!current)
    throw new PriceListNotFoundError()
  if (current.archivedAt !== null)
    return current
  const archived = await deps.store.archiveRow(id, deps.now())
  await deps.audit.append({
    action: 'price_row.archived',
    subjectUserId: null,
    data: { priceRowId: id },
  })
  return archived
}

async function classChoice(deps: PriceListDeps, vehicleClassId: string | null): Promise<PriceLookupClass> {
  if (vehicleClassId === null)
    return { kind: 'none' }
  const found = await deps.store.findClass(vehicleClassId)
  if (!found)
    return { kind: 'missing' }
  if (found.archivedAt !== null)
    return { kind: 'archived', id: found.id }
  return { kind: 'active', id: found.id }
}

/**
 * Suggest a Price. A miss is a result, not an error: the form says the
 * price list has none. Archived classes and archived rows never suggest.
 */
export async function lookupPrice(
  actor: PriceListActor,
  deps: PriceListDeps,
  input: PriceLookupQuery,
): Promise<PriceLookupResult> {
  officeRead(actor)
  const zones = await deps.store.zonesOfLocations([input.startLocationId, input.endLocationId])
  const vehicleClass = await classChoice(deps, input.vehicleClassId)
  const rows = vehicleClass.kind === 'active' ? await deps.store.rowsForClass(vehicleClass.id) : []
  return resolvePrice({
    startZoneId: zones.get(input.startLocationId) ?? null,
    endZoneId: zones.get(input.endLocationId) ?? null,
    vehicleClass,
    rows,
  })
}
