import { defineEventHandler, getRouterParam, toWebRequest } from 'h3'
import { priceRowSchema } from '../../../../shared'
import { archivePriceRow } from '../../../modules/price-list'
import { parsePriceListId, priceListHttpError } from '../../price-list/http'
import { readOfficeBody } from '../../tenant-changed'

/**
 * POST /api/price-rows/:id/archive
 * An Admin archives a price row. There is no delete. A second archive
 * writes nothing. An archived row never suggests a price.
 */
export default defineEventHandler(async (event) => {
  const id = parsePriceListId(getRouterParam(event, 'id'))
  try {
    return priceRowSchema.parse(await archivePriceRow(toWebRequest(event).headers, id, await readOfficeBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
