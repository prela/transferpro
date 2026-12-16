/**
 * Loaders the mail outbox worker calls. They return tenant data and check
 * no role: the worker has no actor (ADR-0050). This array is the only list.
 *
 * A non-test file under server/api or server/routes may import or call a
 * name here only when the function that uses it, or a function enclosing
 * that use, calls `requireRole`, `officeOnly`, or `adminOnly` imported from
 * the tenancy module (`workerLoaderRoleModule`), and that call precedes the use. A
 * local function or any same-named callee does not count. The lint rule
 * `transferpro/worker-loader-role` reads this array.
 *
 * `workerLoaderModules` are the infrastructure files that exist to serve
 * those loaders. Importing one is the same breach as naming a loader.
 * `workerLoaderBarrels` are the module indexes that re-export a loader.
 * `export *` from one of them would publish the loader without naming it.
 *
 * This file stays out of server/. Nitro scans server/modules for its own
 * modules, and an ESM namespace cannot take the setup function it adds.
 */
export const workerUsedLoaders = [
  'loadInvitationAttempt',
  'invitationAttemptStore',
  'loadOutboxAttempt',
  'outboxAttemptStore',
  'mailOutboxStore',
  'readInvitationForMail',
  // The invoice job has no member. The office check ran when the invoice was requested.
  'loadClientBillingForInvoice',
  'appendAuditEntryForJob',
  // The mail job re-enqueues and saves with no actor. The office uses enqueueOutboxJobForOffice (ADR-0050).
  'enqueueMailOutboxJob',
  'saveOutboxAttempt',
  'outboxStoreByKind',
  // Work-order mail. The office readers stay for the office.
  'loadClientNameForWorkOrder',
  'loadLocationForWorkOrder',
  'loadVehicleForWorkOrder',
  // The Driver session asks this with no actor.
  'driverHasHoldingRide',
]

export const workerLoaderModules = [
  'invitation-attempt',
  'work-order-attempt',
]

export const workerLoaderBarrels = [
  'audit',
  'mail',
  'transfers',
  'tenancy',
  // These indexes re-export a work-order loader. `export *` would publish it unnamed.
  'clients',
  'locations',
  'vehicles',
]

/**
 * HTTP code imports `requireRole`, `officeOnly`, and `adminOnly` from the tenancy module
 * index. Tenancy owns the session role. A deep import, a local function,
 * and a same-named import from any other module are not that check.
 */
export const workerLoaderRoleModule = 'tenancy'
