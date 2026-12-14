import { defineEventHandler, readBody, toWebRequest } from 'h3'
import { priceZoneSchema } from '../../shared'
import { createPriceZone } from '../modules/price-list'
import { priceListHttpError } from './price-list/http'

/**
 * POST /api/price-zones
 * An Admin adds a price zone. The name is unique as written. The audit
 * entry records the id and the field name, never the zone name.
 */
export default defineEventHandler(async (event) => {
  try {
    return priceZoneSchema.parse(await createPriceZone(toWebRequest(event).headers, await readBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
