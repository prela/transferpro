import { defineEventHandler, getRouterParam, toWebRequest } from 'h3'
import { vehicleClassSchema } from '../../../../shared'
import { archiveVehicleClass } from '../../../modules/price-list'
import { parsePriceListId, priceListHttpError } from '../../price-list/http'
import { readOfficeBody } from '../../tenant-changed'

/**
 * POST /api/vehicle-classes/:id/archive
 * An Admin archives a class. There is no delete and no restore.
 * A second archive writes nothing. Archived classes never suggest a price.
 */
export default defineEventHandler(async (event) => {
  const id = parsePriceListId(getRouterParam(event, 'id'))
  try {
    return vehicleClassSchema.parse(await archiveVehicleClass(toWebRequest(event).headers, id, await readOfficeBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
