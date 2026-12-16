import type { TenantTransaction } from '../../../core/index'
import { hideDatabaseError } from '../../../core/index'
import { loadDriverIdForPhone } from '../../drivers'
import { TenantAccessError } from '../../tenancy'

/** The signed-in member the phone commands already checked is a Driver. */
export interface PhoneActor {
  readonly role: string
  readonly userId: string
}

/**
 * The one Driver linked to this member, or none.
 * Zero rows and more than one row are the same miss: the caller answers 404.
 * A role refusal stays a 403. A database failure becomes `failure`.
 */
export async function linkedPhoneDriver(
  transaction: TenantTransaction,
  actor: PhoneActor,
  failure: string,
): Promise<{ readonly id: string } | undefined> {
  const linked = await hideDatabaseError(
    () => loadDriverIdForPhone(transaction, actor, actor.userId),
    failure,
    { passthrough: error => error instanceof TenantAccessError },
  )
  return linked.length === 1 ? linked[0] : undefined
}
