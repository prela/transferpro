import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { loadVehicleClass } from '../../price-list'
import { VehicleClassArchivedError, VehicleClassNotFoundError } from './transfer-errors'

/**
 * A class on the booking has to be this Tenant's and still active.
 * Null is no class and is allowed. A missing id and another Tenant's id
 * are the same 404. An archived class is 409 even when the stored class
 * did not change, including an extra vehicle that inherited it. The
 * refusal writes nothing (ADR-0071).
 */
export async function requireLiveVehicleClass(
  transaction: TenantTransaction,
  actor: RoleActor,
  vehicleClassId: string | null,
): Promise<void> {
  if (vehicleClassId === null)
    return
  const vehicleClass = await loadVehicleClass(transaction, actor, vehicleClassId)
  if (!vehicleClass)
    throw new VehicleClassNotFoundError()
  if (vehicleClass.archivedAt !== null)
    throw new VehicleClassArchivedError()
}
