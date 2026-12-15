import { defineEventHandler, getRouterParam, toWebRequest } from 'h3'
import { priceZoneSchema } from '../../../../../../shared'
import { removePriceZoneLocation } from '../../../../../modules/price-list'
import { parsePriceListId, priceListHttpError } from '../../../../price-list/http'
import { readOfficeBody } from '../../../../tenant-changed'

/**
 * POST /api/price-zones/:id/locations/:locationId/remove
 * An Admin takes a Location out of this zone. The membership row is
 * deleted. A Location that is not in this zone is 404.
 */
export default defineEventHandler(async (event) => {
  const zoneId = parsePriceListId(getRouterParam(event, 'id'))
  const locationId = parsePriceListId(getRouterParam(event, 'locationId'))
  try {
    return priceZoneSchema.parse(await removePriceZoneLocation(toWebRequest(event).headers, zoneId, locationId, await readOfficeBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
