import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import type { PriceListDeps } from '../application/ports'
import { parseAddPriceZoneLocation, parseChangePriceRowAmount, parseCreatePriceRow, parseCreatePriceZone, parseCreateVehicleClass, parseIncludeArchivedQuery, parseMovePriceZoneLocation, parsePriceLookupQuery, parseRenamePriceZone, parseRenameVehicleClass } from '../../../../shared'
import { appendAuditEntry } from '../../audit'
import { withOfficeWrite, withTenantFromSession } from '../../tenancy'
import { addPriceZoneLocation as addLocation, archiveVehicleClass as archiveClass, archivePriceRow as archiveRow, changePriceRowAmount as changeAmount, createVehicleClass as createClass, createPriceRow as createRow, createPriceZone as createZone, findVehicleClass, listVehicleClasses as listClasses, listPriceRows as listRows, listPriceZones as listZones, lookupPrice as lookup, movePriceZoneLocation as moveLocation, removePriceZoneLocation as removeLocation, renameVehicleClass as renameClass, renamePriceZone as renameZone } from '../application/service'
import { priceListStore } from './store'

/**
 * The HTTP boundary of the price list. Each function checks the role
 * itself, through the application service, and does not trust the route
 * to have done it. Parsing happens before a session opens. Writes carry
 * the screen Tenant. The module does not import transfers (ADR-0036).
 */

function deps(transaction: TenantTransaction, actor: RoleActor, userId: string): PriceListDeps {
  return {
    store: priceListStore(transaction),
    audit: {
      append: fact => appendAuditEntry(transaction, actor, { ...fact, actorUserId: userId }),
    },
    now: () => new Date(),
  }
}

/**
 * One class in this Tenant, archived or not. A missing id and another
 * Tenant's id are null. The role allow-list runs here: a Driver is 403
 * before the store call. Transfers call this on the booking transaction.
 * The price list stays ignorant of Transfers (ADR-0036, ADR-0071).
 */
export async function loadVehicleClass(transaction: TenantTransaction, actor: RoleActor, id: string) {
  // A class on a booking is office data. The price-list reader checks again (ADR-0050).
  return findVehicleClass(actor, priceListStore(transaction), id)
}

export async function listVehicleClasses(headers: Headers, rawIncludeArchived: unknown) {
  const includeArchived = parseIncludeArchivedQuery(rawIncludeArchived)
  return withTenantFromSession(headers, ({ actor, transaction }) =>
    listClasses({ role: actor.role }, deps(transaction, actor, actor.userId), includeArchived))
}

export async function createVehicleClass(headers: Headers, raw: unknown) {
  return withOfficeWrite(headers, raw, parseCreateVehicleClass, ({ actor, transaction }, input) =>
    createClass({ role: actor.role }, deps(transaction, actor, actor.userId), input))
}

export async function renameVehicleClass(headers: Headers, id: string, raw: unknown) {
  return withOfficeWrite(headers, raw, parseRenameVehicleClass, ({ actor, transaction }, input) =>
    renameClass({ role: actor.role }, deps(transaction, actor, actor.userId), id, input))
}

export async function archiveVehicleClass(headers: Headers, id: string, raw: unknown) {
  return withOfficeWrite(headers, raw, () => undefined, ({ actor, transaction }) =>
    archiveClass({ role: actor.role }, deps(transaction, actor, actor.userId), id))
}

export async function listPriceZones(headers: Headers) {
  return withTenantFromSession(headers, ({ actor, transaction }) =>
    listZones({ role: actor.role }, deps(transaction, actor, actor.userId)))
}

export async function createPriceZone(headers: Headers, raw: unknown) {
  return withOfficeWrite(headers, raw, parseCreatePriceZone, ({ actor, transaction }, input) =>
    createZone({ role: actor.role }, deps(transaction, actor, actor.userId), input))
}

export async function renamePriceZone(headers: Headers, id: string, raw: unknown) {
  return withOfficeWrite(headers, raw, parseRenamePriceZone, ({ actor, transaction }, input) =>
    renameZone({ role: actor.role }, deps(transaction, actor, actor.userId), id, input))
}

export async function addPriceZoneLocation(headers: Headers, zoneId: string, raw: unknown) {
  return withOfficeWrite(headers, raw, parseAddPriceZoneLocation, ({ actor, transaction }, input) =>
    addLocation({ role: actor.role }, deps(transaction, actor, actor.userId), zoneId, input))
}

export async function movePriceZoneLocation(headers: Headers, zoneId: string, locationId: string, raw: unknown) {
  return withOfficeWrite(headers, raw, parseMovePriceZoneLocation, ({ actor, transaction }, input) =>
    moveLocation({ role: actor.role }, deps(transaction, actor, actor.userId), zoneId, locationId, input))
}

export async function removePriceZoneLocation(headers: Headers, zoneId: string, locationId: string, raw: unknown) {
  return withOfficeWrite(headers, raw, () => undefined, ({ actor, transaction }) =>
    removeLocation({ role: actor.role }, deps(transaction, actor, actor.userId), zoneId, locationId))
}

export async function listPriceRows(headers: Headers, rawIncludeArchived: unknown) {
  const includeArchived = parseIncludeArchivedQuery(rawIncludeArchived)
  return withTenantFromSession(headers, ({ actor, transaction }) =>
    listRows({ role: actor.role }, deps(transaction, actor, actor.userId), includeArchived))
}

export async function createPriceRow(headers: Headers, raw: unknown) {
  return withOfficeWrite(headers, raw, parseCreatePriceRow, ({ actor, transaction }, input) =>
    createRow({ role: actor.role }, deps(transaction, actor, actor.userId), input))
}

export async function changePriceRowAmount(headers: Headers, id: string, raw: unknown) {
  return withOfficeWrite(headers, raw, parseChangePriceRowAmount, ({ actor, transaction }, input) =>
    changeAmount({ role: actor.role }, deps(transaction, actor, actor.userId), id, input))
}

export async function archivePriceRow(headers: Headers, id: string, raw: unknown) {
  return withOfficeWrite(headers, raw, () => undefined, ({ actor, transaction }) =>
    archiveRow({ role: actor.role }, deps(transaction, actor, actor.userId), id))
}

export async function lookupPrice(headers: Headers, raw: unknown) {
  const input = parsePriceLookupQuery(raw)
  return withTenantFromSession(headers, ({ actor, transaction }) =>
    lookup({ role: actor.role }, deps(transaction, actor, actor.userId), input))
}
