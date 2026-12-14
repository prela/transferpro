import { defineEventHandler, getQuery, toWebRequest } from 'h3'
import { vehicleClassListSchema } from '../../shared'
import { listVehicleClasses } from '../modules/price-list'
import { priceListHttpError } from './price-list/http'

/**
 * GET /api/vehicle-classes
 * This Tenant's vehicle classes. An Admin or a Dispatcher may read them.
 * A Driver is 403. Archived classes are omitted unless includeArchived=true.
 */
export default defineEventHandler(async (event) => {
  try {
    const vehicleClasses = await listVehicleClasses(toWebRequest(event).headers, getQuery(event).includeArchived)
    return vehicleClassListSchema.parse({ vehicleClasses })
  }
  catch (error) {
    priceListHttpError(error)
  }
})
