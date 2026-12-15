import { defineEventHandler, readBody, toWebRequest } from 'h3'
import { priceRowSchema } from '../../shared'
import { createPriceRow } from '../modules/price-list'
import { priceListHttpError } from './price-list/http'

/**
 * POST /api/price-rows
 * An Admin adds a price. The amount is a two-place decimal above 0.
 * The currency is EUR and is not a request field. One active row per
 * from-zone, to-zone, and class. A row from a zone to itself is allowed.
 * The audit entry names the fields and does not store the amount.
 */
export default defineEventHandler(async (event) => {
  try {
    return priceRowSchema.parse(await createPriceRow(toWebRequest(event).headers, await readBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
