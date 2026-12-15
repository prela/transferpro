import { defineEventHandler, readBody, toWebRequest } from 'h3'
import { vehicleClassSchema } from '../../shared'
import { createVehicleClass } from '../modules/price-list'
import { priceListHttpError } from './price-list/http'

/**
 * POST /api/vehicle-classes
 * An Admin adds a vehicle class. An invalid body is 400 and is parsed
 * before a session opens. A Dispatcher or a Driver is 403. The audit
 * entry records the id and the field name, never the class name.
 */
export default defineEventHandler(async (event) => {
  try {
    return vehicleClassSchema.parse(await createVehicleClass(toWebRequest(event).headers, await readBody(event)))
  }
  catch (error) {
    priceListHttpError(error)
  }
})
