/**
 * How the Cjenik screen arranges the price list (ADR-0071).
 * The SQL list is byte order. The screen uses Croatian alphabetical order,
 * so Č sits with C. A missing name stays blank: an id is not a label.
 * The amount is the stored two-place text plus the currency word. A float
 * never becomes the label.
 */

export interface PriceListZoneMembership {
  readonly id: string
  readonly name: string
  readonly locationIds: readonly string[]
}

export interface PriceRowSource {
  readonly id: string
  readonly fromZoneId: string
  readonly toZoneId: string
  readonly vehicleClassId: string
  readonly amount: string
  readonly currency: 'EUR'
  readonly archivedAt: string | null
}

export interface PriceRowLine {
  readonly id: string
  readonly fromZoneId: string
  readonly toZoneId: string
  readonly vehicleClassId: string
  readonly fromZoneName: string
  readonly toZoneName: string
  readonly className: string
  readonly amount: string
  readonly amountLabel: string
  readonly archivedAt: string | null
}

const conflictKeys = {
  vehicle_class_name_taken: 'priceList.classNameTaken',
  price_zone_name_taken: 'priceList.zoneNameTaken',
  location_in_zone: 'priceList.locationInZone',
  price_row_exists: 'priceList.rowExists',
  price_row_archived: 'priceList.rowArchived',
} as const

export type PriceListFailureKey
  = (typeof conflictKeys)[keyof typeof conflictKeys]
    | 'priceList.forbidden'
    | 'priceList.rejected'
    | 'priceList.signedOut'
    | 'priceList.notFound'
    | 'priceList.loadFailed'
    | 'priceList.saveFailed'

/** Croatian order. Case does not change the letter, then the written form breaks the tie. */
export function compareCatalogName(left: string, right: string): number {
  const base = left.localeCompare(right, 'hr', { sensitivity: 'base' })
  if (base !== 0)
    return base
  return left.localeCompare(right, 'hr')
}

/**
 * The zone a Location is in now, when the office is about to put it in
 * `targetZoneId`. Null when it is in no zone, or already in that zone:
 * those are not a move, so the screen must not claim one.
 */
export function zoneALocationLeaves(
  zones: readonly PriceListZoneMembership[],
  locationId: string,
  targetZoneId: string,
): { readonly id: string, readonly name: string } | null {
  const current = zones.find(zone => zone.locationIds.includes(locationId))
  if (!current || current.id === targetZoneId)
    return null
  return { id: current.id, name: current.name }
}

/** From-zone, then to-zone, then class. A zone to itself sorts with that from-zone. */
export function priceRowLines(
  rows: readonly PriceRowSource[],
  zones: readonly { readonly id: string, readonly name: string }[],
  classes: readonly { readonly id: string, readonly name: string }[],
  currencyLabel: string,
): PriceRowLine[] {
  const zoneName = new Map(zones.map(zone => [zone.id, zone.name]))
  const className = new Map(classes.map(vehicleClass => [vehicleClass.id, vehicleClass.name]))
  return rows.map(row => ({
    id: row.id,
    fromZoneId: row.fromZoneId,
    toZoneId: row.toZoneId,
    vehicleClassId: row.vehicleClassId,
    fromZoneName: zoneName.get(row.fromZoneId) ?? '',
    toZoneName: zoneName.get(row.toZoneId) ?? '',
    className: className.get(row.vehicleClassId) ?? '',
    amount: row.amount,
    amountLabel: `${row.amount} ${currencyLabel}`,
    archivedAt: row.archivedAt,
  })).sort((left, right) =>
    compareCatalogName(left.fromZoneName, right.fromZoneName)
    || compareCatalogName(left.toZoneName, right.toZoneName)
    || compareCatalogName(left.className, right.className)
    || left.id.localeCompare(right.id),
  )
}

/** A fixed message key. The response body is not shown. */
export function priceListFailureKey(
  status: number | undefined,
  code: string | undefined,
  during: 'load' | 'save',
): PriceListFailureKey {
  if (code !== undefined && Object.hasOwn(conflictKeys, code))
    return conflictKeys[code as keyof typeof conflictKeys]
  switch (status) {
    case 400: return 'priceList.rejected'
    case 401: return 'priceList.signedOut'
    case 403: return 'priceList.forbidden'
    case 404: return 'priceList.notFound'
    default: return during === 'load' ? 'priceList.loadFailed' : 'priceList.saveFailed'
  }
}
