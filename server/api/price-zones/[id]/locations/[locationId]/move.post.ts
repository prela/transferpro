import { defineEventHandler, getRouterParam, readBody, toWebRequest } from 'h3'
import { priceZoneSchema } from '../../../../../../shared'
import { movePriceZoneLocation } from '../../../../../modules/price-list'
import { parsePriceListId, priceListHttpError } from '../../../../price-list/http'

/**
 * POST /api/price-zones/:id/locations/:locationId/move
 * An Admin moves a Location from this zone to the zone in the body.
 * The URL names the zone the Location is in now. A wrong current zone
 * is 404. Moving onto the zone it is already in writes nothing.
 */
export default defineEventHandler(async (event) => {
  const zoneId = parsePriceListId(getRouterParam(event, 'id'))
  const locationId = parsePriceListId(getRouterParam(event, 'locationId'))
  try {
    return priceZoneSchema.parse(await movePriceZoneLocation(toWebRequest(event).headers, zoneId, locationId, await readBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
