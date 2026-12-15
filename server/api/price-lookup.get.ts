import { defineEventHandler, getQuery, toWebRequest } from 'h3'
import { priceLookupSchema } from '../../shared'
import { lookupPrice } from '../modules/price-list'
import { priceListHttpError } from './price-list/http'

/**
 * GET /api/price-lookup
 * Suggest a price for a start Location, an end Location, and a vehicle
 * class. An Admin or a Dispatcher may ask. A Driver is 403. A miss is a
 * result, not an error. This route does not write, so it carries no
 * office claim.
 */
export default defineEventHandler(async (event) => {
  try {
    return priceLookupSchema.parse(await lookupPrice(toWebRequest(event).headers, getQuery(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
