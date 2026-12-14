import { defineEventHandler, toWebRequest } from 'h3'
import { priceZoneListSchema } from '../../shared'
import { listPriceZones } from '../modules/price-list'
import { priceListHttpError } from './price-list/http'

/**
 * GET /api/price-zones
 * This Tenant's price zones and the Locations in each. An Admin or a
 * Dispatcher may read them. A Driver is 403. Zones are not archived.
 */
export default defineEventHandler(async (event) => {
  try {
    const priceZones = await listPriceZones(toWebRequest(event).headers)
    return priceZoneListSchema.parse({ priceZones })
  }
  catch (error) {
    priceListHttpError(error)
  }
})
