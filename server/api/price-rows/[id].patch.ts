import { defineEventHandler, getRouterParam, readBody, toWebRequest } from 'h3'
import { priceRowSchema } from '../../../shared'
import { changePriceRowAmount } from '../../modules/price-list'
import { parsePriceListId, priceListHttpError } from '../price-list/http'

/**
 * PATCH /api/price-rows/:id
 * An Admin changes the amount. The same amount writes nothing.
 * An archived row is 409. A missing id is 404.
 */
export default defineEventHandler(async (event) => {
  const id = parsePriceListId(getRouterParam(event, 'id'))
  try {
    return priceRowSchema.parse(await changePriceRowAmount(toWebRequest(event).headers, id, await readBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
