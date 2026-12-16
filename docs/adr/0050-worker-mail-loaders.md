# Worker mail loaders check no role

Status: accepted; updated 15 December 2026

## Context

AGENTS.md says every loader that returns tenant data enforces the role allow-list itself, and that there is no exception without an ADR.

The mail outbox worker calls `loadInvitationAttempt`, `invitationAttemptStore`, `loadOutboxAttempt`, `outboxAttemptStore`, `mailOutboxStore`, and `readInvitationForMail`. The worker has no actor, so those loaders cannot check a role. The HTTP resend route does not call them. `resendFailedMail` checks the role, then loads. Issue #344 asks for a structural guard rather than a role check inside the loaders. The owner accepted this on 21 October 2026.

## Decision

We will not add a role check to those loaders. The only list of them is `workerUsedLoaders` in `eslint/worker-used-loaders.mjs`.

A file under `server/api/` or `server/routes/` that is not a test may import or call one only when the function that uses it, or a function enclosing that use, calls `requireRole`, `officeOnly`, or `adminOnly` imported from the tenancy module (`workerLoaderRoleModule` in that same file). The call has to precede the loader use. A local function, any same-named callee, and a call in a different function do not count. `transferpro/worker-loader-role` fails the file otherwise. Module code and tests stay outside the rule. The worker and `resendFailedMail` keep calling the loaders.

## Consequences

A future HTTP route can call a loader only from a handler that imports `officeOnly` or `requireRole` from the tenancy module and calls it before the use. RLS still limits the row to the tenant. The role limit for that call is the lint rule, not a check inside the loader. This ADR is the exception AGENTS.md requires.

## Update, 15 December 2026

The owner confirmed this update on 15 December 2026, in the grill of step 34 of #206, the pre-pilot security gate. The gate found that the rule above covered the mail worker's loaders, while many other loaders that leave their module checked no role either. Their only check sat in each module's access layer. The worker also composed work-order mail through `loadClient`, `loadLocation`, and `loadVehicle`, which are not on the list. There was no shared guard: every module kept its own `officeOnly`, `adminOnly`, `officeRead`, or `driverOnly`, and some of them refused only the Driver. Tenancy exported neither `officeOnly` nor `requireRole`, so the names this record required did not exist.

### Every exported reader takes the actor

Every function exported from a module's `index.ts` that reads tenant rows takes the `Actor` and checks its own allow-list. That includes presence checks, lists of active ids, settings reads, and capacity verdicts, not only functions named `load…`. Functions exported only for tests leave `index.ts`.

Where a Driver needs a subset of what the office reads, a separate Driver loader returns the smaller shape and allows the Driver only. One loader does not return different shapes by role.

### Worker-only loaders

A job, or a plugin, that runs with no actor reads through narrow worker-only loaders that return only what it needs. They check no role, and they join `workerUsedLoaders`, so the lint rule keeps them out of HTTP code. The work-order mail gets its own loaders in place of `loadClient`, `loadLocation`, and `loadVehicle`. `driverHasHoldingRide` follows the same path if it has no actor. There is no system actor, and no loader takes an optional role.

### One shared guard

The tenancy module exports `requireRole(actor, allowedRoles)`, with `officeOnly` and `adminOnly` built on it. They replace every local copy. An HTTP use of a listed loader must be preceded by `requireRole`, `officeOnly`, or `adminOnly` imported from the tenancy module. The other conditions of the rule above stay.

### Proof and the second lint rule

Each module has one table-driven test. It calls every exported reader with a role outside its allow-list, and with an unknown role, and expects a refusal before any query.

A second lint rule refuses a function exported from a module's `index.ts` that takes a tenant transaction and no `Actor`, unless it is on `workerUsedLoaders`. It started as a warning and became an error when the last loader phase merged (T5, #708). A `TenantTransaction` that appears only as a parameter of a nested callback is not that function's transaction.

The shared guard and the lint rules landed in T2, loader phase 0 of the step 34 security gate. The second rule is an error as of T5.
