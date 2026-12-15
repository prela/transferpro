import { defineEventHandler, getQuery, toWebRequest } from 'h3'
import { priceRowListSchema } from '../../shared'
import { listPriceRows } from '../modules/price-list'
import { priceListHttpError } from './price-list/http'

/**
 * GET /api/price-rows
 * This Tenant's price rows. An Admin or a Dispatcher may read them.
 * A Driver is 403. Archived rows are omitted unless includeArchived=true.
 */
export default defineEventHandler(async (event) => {
  try {
    const priceRows = await listPriceRows(toWebRequest(event).headers, getQuery(event).includeArchived)
    return priceRowListSchema.parse({ priceRows })
  }
  catch (error) {
    priceListHttpError(error)
  }
})
