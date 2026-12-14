import type { AuditFact, PriceLookupQuery, PriceRow, PriceZone, VehicleClass } from '../../../../shared'
import type { PriceLookupRow } from '../domain/lookup'

export type { PriceLookupRow } from '../domain/lookup'

/**
 * The actor the route already resolved. The user id stays in the
 * infrastructure closure that appends the audit entry, so this tier
 * never handles it.
 */
export interface PriceListActor {
  readonly role: string
}

/** One append on the caller's transaction. The actor is already bound. */
export interface PriceListAudit {
  append: (fact: AuditFact) => Promise<void>
}

/**
 * The price-list rows of one Tenant. The implementation runs under the
 * tenant session. A missing id and another Tenant's id are both null.
 * `lock*` takes `for update` so a second command waits and then sees the
 * first command's commit.
 */
export interface PriceListStore {
  listClasses: (includeArchived: boolean) => Promise<VehicleClass[]>
  findClass: (id: string) => Promise<VehicleClass | null>
  lockClass: (id: string) => Promise<VehicleClass | null>
  activeClassNameTaken: (name: string, exceptId: string | null) => Promise<boolean>
  insertClass: (name: string) => Promise<VehicleClass>
  updateClassName: (id: string, name: string) => Promise<VehicleClass>
  archiveClass: (id: string, archivedAt: Date) => Promise<VehicleClass>

  listZones: () => Promise<PriceZone[]>
  lockZone: (id: string) => Promise<PriceZone | null>
  findZone: (id: string) => Promise<PriceZone | null>
  zoneNameTaken: (name: string, exceptId: string | null) => Promise<boolean>
  insertZone: (name: string) => Promise<PriceZone>
  updateZoneName: (id: string, name: string) => Promise<PriceZone>

  lockMembership: (locationId: string) => Promise<{ zoneId: string } | null>
  insertMembership: (zoneId: string, locationId: string) => Promise<void>
  updateMembership: (locationId: string, zoneId: string) => Promise<void>
  deleteMembership: (locationId: string) => Promise<void>

  listRows: (includeArchived: boolean) => Promise<PriceRow[]>
  lockRow: (id: string) => Promise<PriceRow | null>
  findActiveRow: (fromZoneId: string, toZoneId: string, vehicleClassId: string) => Promise<PriceRow | null>
  insertRow: (input: { fromZoneId: string, toZoneId: string, vehicleClassId: string, amount: string }) => Promise<PriceRow>
  updateRowAmount: (id: string, amount: string) => Promise<PriceRow>
  archiveRow: (id: string, archivedAt: Date) => Promise<PriceRow>

  zonesOfLocations: (locationIds: readonly string[]) => Promise<ReadonlyMap<string, string>>
  rowsForClass: (vehicleClassId: string) => Promise<readonly PriceLookupRow[]>
}

export interface PriceListDeps {
  readonly store: PriceListStore
  readonly audit: PriceListAudit
  readonly now: () => Date
}

export type { PriceLookupQuery }
