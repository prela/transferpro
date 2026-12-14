import { defineEventHandler, getRouterParam, readBody, toWebRequest } from 'h3'
import { priceZoneSchema } from '../../../shared'
import { renamePriceZone } from '../../modules/price-list'
import { parsePriceListId, priceListHttpError } from '../price-list/http'

/**
 * PATCH /api/price-zones/:id
 * An Admin renames a zone. The same stored text writes nothing.
 * A missing id is 404. A name another zone already has is 409.
 */
export default defineEventHandler(async (event) => {
  const id = parsePriceListId(getRouterParam(event, 'id'))
  try {
    return priceZoneSchema.parse(await renamePriceZone(toWebRequest(event).headers, id, await readBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
