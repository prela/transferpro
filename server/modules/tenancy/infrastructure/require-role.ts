/**
 * One role guard for every module (ADR-0050). The check is an allow-list:
 * a role that is not named is refused, including a role added later.
 * `officeOnly` is Admin and Dispatcher. `adminOnly` is Admin.
 * Callers pass the actor, not a bare role, so the guard and the loader
 * agree on who is asking. The role is a string because a future role,
 * and an unknown one, must be refusible here. `Actor.role` is still
 * only the three Tenant roles the session accepts today.
 *
 * The thrown error carries no user id. A refusal that must name the
 * person for a log builds that `TenantAccessError` at the call site.
 */

export class TenantAccessError extends Error {
  readonly statusCode: 401 | 403 | 409

  /**
   * Set when a signed-in user is refused, so a platform log can name the
   * actor without a second session read. Absent on 401.
   */
  readonly userId?: string

  constructor(statusCode: 401 | 403 | 409, userId?: string) {
    super(statusCode === 401 ? 'Unauthorized' : statusCode === 409 ? 'Conflict' : 'Forbidden')
    this.name = 'TenantAccessError'
    this.statusCode = statusCode
    this.userId = userId
  }
}

/** The person the check is about. Only `role` is read. */
export interface RoleActor {
  readonly role: string
}

/**
 * Refuse unless `actor.role` is one of `allowedRoles`.
 * The list is the caller's allow-list, not a deny-list of Driver.
 */
export function requireRole(actor: RoleActor, allowedRoles: readonly string[]): void {
  if (!allowedRoles.includes(actor.role))
    throw new TenantAccessError(403)
}

/** Admin and Dispatcher. A Driver, and any other role, is 403. */
export function officeOnly(actor: RoleActor): void {
  requireRole(actor, ['admin', 'dispatcher'])
}

/** Admin alone. A Dispatcher, a Driver, and any other role are 403. */
export function adminOnly(actor: RoleActor): void {
  requireRole(actor, ['admin'])
}
