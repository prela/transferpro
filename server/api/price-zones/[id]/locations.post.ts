import { defineEventHandler, getRouterParam, readBody, toWebRequest } from 'h3'
import { priceZoneSchema } from '../../../../shared'
import { addPriceZoneLocation } from '../../../modules/price-list'
import { parsePriceListId, priceListHttpError } from '../../price-list/http'

/**
 * POST /api/price-zones/:id/locations
 * An Admin puts a Location in this zone. A Location already in this zone
 * writes nothing. A Location already in another zone is 409. A missing
 * Location, including another Tenant's, is 404.
 */
export default defineEventHandler(async (event) => {
  const id = parsePriceListId(getRouterParam(event, 'id'))
  try {
    return priceZoneSchema.parse(await addPriceZoneLocation(toWebRequest(event).headers, id, await readBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
