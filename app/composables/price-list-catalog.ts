import type { OfficeLocation, PriceRow, PriceZone, VehicleClass } from '../../shared'
import { officeLocationListSchema, priceListFailureKey, priceRowListSchema, priceZoneListSchema, vehicleClassListSchema } from '../../shared'
import { errorCode, httpStatus } from '../transfer-day-http'

/**
 * One read for the whole Cjenik screen. A class added in the first section
 * has to appear in the price-row picker, so the three sections share this
 * state instead of each keeping a copy. Archived classes and rows stay in
 * the payload so a visible row can still name them. The checkbox only
 * hides them.
 */
export function usePriceListCatalog() {
  const classes = useState<VehicleClass[]>('price-list-classes', () => [])
  const zones = useState<PriceZone[]>('price-list-zones', () => [])
  const rows = useState<PriceRow[]>('price-list-rows', () => [])
  const locations = useState<OfficeLocation[]>('price-list-locations', () => [])
  const loading = useState('price-list-loading', () => true)
  const ready = useState('price-list-ready', () => false)
  const loadErrorKey = useState<ReturnType<typeof priceListFailureKey> | null>('price-list-load-error', () => null)

  async function load() {
    loading.value = true
    loadErrorKey.value = null
    try {
      const [classBody, zoneBody, rowBody, locationBody] = await Promise.all([
        $fetch('/api/vehicle-classes?includeArchived=true'),
        $fetch('/api/price-zones'),
        $fetch('/api/price-rows?includeArchived=true'),
        $fetch('/api/locations?includeArchived=true'),
      ])
      classes.value = vehicleClassListSchema.parse(classBody).vehicleClasses
      zones.value = priceZoneListSchema.parse(zoneBody).priceZones
      rows.value = priceRowListSchema.parse(rowBody).priceRows
      locations.value = officeLocationListSchema.parse(locationBody).locations
      ready.value = true
    }
    catch (error) {
      loadErrorKey.value = priceListFailureKey(httpStatus(error), errorCode(error), 'load')
    }
    finally {
      loading.value = false
    }
  }

  return { classes, zones, rows, locations, loading, ready, loadErrorKey, load }
}
