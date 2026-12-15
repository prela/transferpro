import { defineEventHandler, getRouterParam, readBody, toWebRequest } from 'h3'
import { vehicleClassSchema } from '../../../shared'
import { renameVehicleClass } from '../../modules/price-list'
import { parsePriceListId, priceListHttpError } from '../price-list/http'

/**
 * PATCH /api/vehicle-classes/:id
 * An Admin renames a class. The same stored text writes nothing.
 * A missing id is 404. An active name that differs only by case is 409.
 */
export default defineEventHandler(async (event) => {
  const id = parsePriceListId(getRouterParam(event, 'id'))
  try {
    return vehicleClassSchema.parse(await renameVehicleClass(toWebRequest(event).headers, id, await readBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
