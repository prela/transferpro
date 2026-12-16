import type { VehicleList } from '../../../../shared'
import { parseCreateVehicle, parseVehiclePatch } from '../../../../shared'
import { officeOnly, withOfficeWrite, withTenantFromSession } from '../../tenancy'
import { addVehicle, archiveStoredVehicle, correctVehicle, loadVehicles, VehicleArchivedError, VehicleArchivedPlateError, VehicleNotFoundError, VehiclePlateTakenError } from './vehicles'

export { VehicleArchivedError, VehicleArchivedPlateError, VehicleNotFoundError, VehiclePlateTakenError }

/** This Tenant's Vehicles. A driver is 403. Another Tenant sees none. */
export async function listVehicles(headers: Headers, includeArchived: boolean): Promise<VehicleList> {
  return withTenantFromSession(headers, async ({ actor, transaction }) => {
    // A driver sees their own Rides. Adding a Vehicle is office work.
    officeOnly(actor)
    return { vehicles: await loadVehicles(transaction, actor, includeArchived) }
  })
}

/**
 * Add a Vehicle. The body is parsed first, so an invalid plate or date never
 * opens a session. A driver is 403. The insert and `vehicle.created` commit together.
 */
export async function createVehicle(headers: Headers, raw: unknown) {
  return withOfficeWrite(headers, raw, parseCreateVehicle, async ({ actor, transaction }, input) => {
    officeOnly(actor)
    return addVehicle(transaction, actor, actor.userId, input)
  })
}

/**
 * Correct a Vehicle. The id and the body are parsed first. A missing Vehicle
 * is 404. A patch that matches the row writes nothing.
 */
export async function updateVehicle(headers: Headers, vehicleId: string, raw: unknown) {
  return withOfficeWrite(headers, raw, parseVehiclePatch, async ({ actor, transaction }, patch) => {
    officeOnly(actor)
    return correctVehicle(transaction, actor, actor.userId, vehicleId, patch)
  })
}

/**
 * Archive a Vehicle. It leaves the default list. There is no delete.
 * A second archive writes nothing.
 */
export async function archiveVehicle(headers: Headers, vehicleId: string, raw?: unknown) {
  return withOfficeWrite(headers, raw, () => undefined, async ({ actor, transaction }) => {
    officeOnly(actor)
    return archiveStoredVehicle(transaction, actor, actor.userId, vehicleId)
  })
}
