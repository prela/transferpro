# Pre-pilot security gate (R1)

Reviewed on 15 December 2026 against `develop` at `518647efe3220e7c8f3f3bfa86fb61172af7d59b`. The standard is OWASP ASVS 5.0.0, the seventy Level 1 requirements. Chapters V16 and V17 have no Level 1 requirement, so this report does not list them. Level 2 stays post-pilot.

This is the first review. It fixes no code and opens no ticket. R2 re-checks every status from the merged code before the freeze. The owner signs the gate off in R2's pull request, not here. This report grants no exception after the freeze. An exception is decided later, for one named blocker that did not land.

A status is **pass**, **fix** (the gate ticket that covers it), or **n/a** (with a reason). Evidence is a test name or a place in the code. A finding with no gate ticket is a question at the end. R1 does not decide it.

## Pilot-blocker rule

A finding blocks the pilot when it can:

1. expose or change another Tenant's data;
2. let a role act outside its allow-list;
3. put a secret or personal data in a log, audit entry, error event, or response;
4. let production run a fake adapter or an unsafe setting; or
5. miss an ASVS Level 1 item that protects data or sign-in, with no written n/a.

Other Level 1 misses are recorded and do not block. T2 to T5 are not blockers: the session still refuses any role other than Admin, Dispatcher, and Driver, so the five Driver deny-lists match the allow-list until a fourth role exists. The owner decided that on 15 December 2026. T10, and the header work in T9 beyond HSTS and `frame-ancestors`, are not blockers either. They are still due by the end of 23 December 2026.

### Blockers

| Finding | Ticket | Rule |
| --- | --- | --- |
| The RLS catalogue does not lock the policy shape, the `PUBLIC` revoke, the `DELETE` list, or the cross-tenant test map. `invoicing_create_gate` has no cross-tenant read or write test. `invoices` has no cross-tenant write test. `tenant_settings` still grants `DELETE` to the app role. | T1 | 1 |
| Sign-in and invitation accept can share one limit counter behind the reverse proxy. `TRUSTED_PROXIES` is not implemented. | T6 | 5 |
| A password being set is not checked against a common-password list. | T7 | 5 |
| Production can boot with `INVOICING=fake`, and with an auth URL that uses `http:`. | T8 | 4 |
| Boot does not refuse the migrate URL in the app env. | T8 | 4 |
| The demo seed still runs when `DEPLOY_ENV` is unset and the console mailer is on. | T8 | 5 |
| The redaction list misses `mailallowlist`, `dsn`, and `passphrase`, and does not redact the flight-status page address whole. | T8 | 3 |
| Responses send no HSTS policy, and no `frame-ancestors 'none'`. | T9 | 5 |

## Questions for the owner

These are not tickets. A rating here is only blocker or not. The remedy stays with the owner.

1. **Sessions after a grant is removed.** Removing a member deletes that member's session rows for the Tenant (`removeMember` in `server/modules/tenancy/infrastructure/member-management.ts`). Suspending a Tenant does not delete session rows; the next request is 403 (`deactivates the next request` in `server/modules/platform/infrastructure/platform-role.rls.test.ts`). `revokeSuperadmin` in `server/modules/platform/infrastructure/operator.ts` deletes the grant and leaves the session rows. Is a refusal on the next request enough for V7.4.2, or must those rows be deleted? Rated not a blocker: the suspended Tenant and the revoked grant cannot be used on the next request.
2. **TLS at the platform.** The app does not choose TLS versions or certificates (V12.1.1 and V12.2.2 are n/a below, with that reason). The owner confirms, outside this repository, that the platform allows only TLS 1.2 and 1.3 and serves a publicly trusted certificate. Rated not a blocker: the n/a is written, so point 5 does not apply.
3. **Invoice document link on read.** V1.2.2 stays pass on the writer check. The current-tool adapter stores a document link only when it starts with `https://` (`documentOf` in `server/modules/invoicing/infrastructure/current-tool.ts`). The fake adapter uses the same scheme. The column is unconstrained text, and the Ride detail binds the stored value to `href` (`app/components/TransferRideDetail.vue`) without a second check. Does the owner want that second check? Rated not a blocker: the writer does not store another scheme.

## Step 34 owner migration check

**fix (T1).** T1 is not merged. The answer below is what `develop` does today.

The catalogue test is `better Auth tables are not tenant tables, and every app table is` in `server/modules/tenancy/infrastructure/tenant-member.rls.test.ts`. It fails when an `app` base table lacks row security, forced row security, or a `tenant_id` column. It does not assert a `tenant_isolation` policy with both `USING` and `WITH CHECK`, that every other policy is restrictive, that `PUBLIC` has no privilege, that `DELETE` is only on a fixed list, or that each table maps to a cross-tenant test.

`DELETE` granted to the app role on `app` tables:

| Table | Migration | ADR |
| --- | --- | --- |
| `tenant_settings` | `db/migrations/0000_tenant_settings.sql` | None. ADR-0015 says the row is never deleted. T1 revokes this grant. |
| `roster` | `db/migrations/0015_roster.sql` | ADR-0073 |
| `mail_outbox` | `db/migrations/0048_mail_outbox_retention.sql` | ADR-0045 |
| `unavailability_windows` | `db/migrations/0049_unavailability_windows.sql` | ADR-0034 |
| `client_contact_persons` | `db/migrations/0053_contact_person_retention.sql` | ADR-0049 |
| `price_zone_membership` | `db/migrations/0073_price_list.sql` | ADR-0071 |

No other `app` table grants `DELETE` to the app role. The queue schema grant is not an `app` table.

Cross-tenant test, in a Tenant session as the app role. The test title is the evidence. "Read or change" means the other Tenant's rows are not visible and a write does not land, unless the note says less:

| Table | Test |
| --- | --- |
| `tenant_settings` | `tenant B cannot read or write Tenant A settings` in `tenant-settings.rls.test.ts` |
| `audit_entry` | `a session reads its own Tenant's entries only` and `the app role cannot insert, update, delete, or truncate an entry` in `audit-entry.rls.test.ts`. The app role cannot write the table at all, so there is no separate cross-tenant update. |
| `clients` | `tenant B cannot read or change Tenant A clients` in `client.rls.test.ts` |
| `drivers` | `tenant B cannot read or change Tenant A drivers` in `driver.rls.test.ts` |
| `vehicles` | `tenant B cannot read or change Tenant A vehicles` in `vehicle.rls.test.ts` |
| `locations` | `tenant B cannot read or change Tenant A locations` in `location.rls.test.ts` |
| `roster` | `tenant B cannot read or change Tenant A roster rows, and Tenant A can delete its own` in `roster.rls.test.ts` |
| `transfers`, `rides` | `tenant B cannot read or change Tenant A transfers or rides, and a second Ride is refused` in `transfer.rls.test.ts` |
| `ride_alert` | `tenant B cannot read or write Tenant A decline alerts` in `transfer.rls.test.ts` |
| `mail_outbox` | `hides Tenant A entries from Tenant B, and Tenant B cannot change or delete them` in `outbox.rls.test.ts` |
| `unavailability_windows` | `keeps another Tenant out of every window read and write` in `unavailability.rls.test.ts` |
| `client_contact_persons` | `tenant B cannot read or change Tenant A contact persons` in `contact-person.rls.test.ts` |
| `partners` | `tenant B cannot read or change Tenant A partners` in `partner.rls.test.ts` |
| `client_notes` | `tenant B cannot read or change Tenant A notes` in `client-note.rls.test.ts` |
| `client_billing_details` | `tenant B cannot read or change Tenant A billing details` in `client-billing.rls.test.ts` |
| `invoicing_settings` | `stores ciphertext only, and Tenant A cannot read or write Tenant B` in `settings.rls.test.ts` |
| `invoices` | `server/api/transfers/invoice.rls.test.ts` proves the other Tenant's rows are not visible. It does not prove an insert or an update with the other Tenant's id is refused. |
| `invoicing_create_gate` | None. The same file uses the table as the owner role inside one Tenant's flow. |
| `operating_area` | `hides another Tenant's area and refuses a cross-tenant write` in `operating-area.rls.test.ts` |
| `vehicle_classes`, `price_zones`, `price_zone_membership`, `price_rows` | `tenant B cannot read or change Tenant A classes, zones, membership, or rows` in `price-list.rls.test.ts` |

The views `tenant_member` and `tenant_invitation` are not base tables. The catalogue test checks the app role's privileges on them.

## Throws that put a value in the message

The logger and the error tracker do not scan `Error.message` for personal data, and that stays so. `redact` in `shared/redact.ts` copies `message` and `stack` through. The only scrub on a string is the invitation bearer and the reset bearer. A value placed in a message can reach a log.

Every production `throw` whose message interpolates a value was read. None of them put a secret or personal data in the message. Verdicts:

| Place | What the message includes | Verdict |
| --- | --- | --- |
| `shared/date.ts` (three sites), `shared/format-instant.ts` | The name of a missing format part | Safe |
| `scripts/assert-image-secrets.mjs` | The flag name that lacks a value | Safe |
| `scripts/legacy-import/args.ts`, `server/modules/platform/infrastructure/args.ts`, `server/modules/tenancy/infrastructure/tenant-create-args.ts`, `server/modules/tenancy/infrastructure/operating-area-args.ts` | The argument name, or a fixed usage line | Safe. A passphrase or password passed as an argument is refused with a fixed sentence that does not echo it. |
| `scripts/demo-seed.ts`, `server/modules/tenancy/infrastructure/demo-seed.ts`, `server/modules/tenancy/infrastructure/create-tenant.ts`, `server/modules/platform/infrastructure/operator.ts`, `server/modules/tenancy/infrastructure/operating-area.ts` | The length bounds, or the database role name | Safe. The password is not in the message. |
| `server/modules/tenancy/infrastructure/demo-seed-area.ts` (`partialSentence`) | The names of the area variables that are set | Safe. The values are not in the message. |
| `scripts/rls-database.mjs`, `scripts/e2e-database.mjs` | The env key, and that the URL must name the suite database | Safe. The URL is not in the message. |
| `scripts/s3-object.mjs` | Invalid setting names, or the method, the HTTP status, and the provider code element | Safe. The response body and the secret are not in the message. |
| `server/core/infrastructure.ts` | The job name; or the database role name and a fixed reason (`is superuser`, `has BYPASSRLS`, `owns a table in schema app`) | Safe. The connection string is not in the message. |

Some throws next to secrets use a fixed phrase, so they are not in the table above. `JobPayloadError` says `unknown job` or `invalid job payload` (`server/core/job-payloads.ts`). The invoicing token errors in `server/modules/invoicing/domain/token-cipher.ts` do not carry the plaintext. `TenantAccessError` says `Unauthorized`, `Forbidden`, or `Conflict` (`server/modules/tenancy/infrastructure/session.ts`), and the user id sits on a separate field. `MemberAccessError` in `server/modules/tenancy/infrastructure/member-management.ts` uses a fixed phrase.

Test and e2e files contain 276 interpolating `throw` lines. They run in the test runner, not in the app. Verdict: not a finding. A failed test can print a response body. That output is not an app log, an audit entry, or an error event.

## Known evidence

Recorded as the spec asked. All four hold on this commit.

- **Audit.** `auditFactSchema` in `shared/audit-entry.ts` is strict per action. `shared/audit-entry.test.ts` rejects an email or a name in `data`. The database check `audit_entry_shape` in `db/audit-entry.ts` matches that shape. ADR-0014.
- **Mail outbox.** The row shape is `mail_outbox_kind`, `mail_outbox_state`, and `mail_outbox_shape` in `db/migrations/0045_mail_outbox.sql`. The insert stores ids and a status, not an address (`recordWorkOrder` in `server/modules/mail/infrastructure/outbox.ts`). `workOrderEntry` in that file checks the uuids and the status enum. It is `z.object`, so an extra key is dropped rather than refused, and the insert never writes it. `hides Tenant A entries from Tenant B` and `forces row level security and stores no address, name, subject, or body` are in `outbox.rls.test.ts`.
- **Job payloads.** `jobPayloads` and `assertJobPayload` in `server/core/job-payloads.ts` accept only uuids, an ISO instant, or an enum, and refuse an extra key, before insert. Send calls that check in `server/core/infrastructure.ts`. Schedule uses the same check: `schedule refuses an unknown name and a payload with an extra key, and inserts neither` in `server/core/job-queue.rls.test.ts`. The queue stores jsonb. There is no second check constraint on that column. A payload that fails the registry is not stored.
- **Ride CSV.** `guardFormula` in `shared/ride-export.ts` prefixes a text cell that starts like a formula. `shared/ride-export.test.ts` covers a formula-like cell and a cell that starts with a tab or a carriage return.

## ASVS 5.0.0 Level 1

Counts: 44 pass, 8 fix, 18 n/a.

### V1 Encoding and Sanitization

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V1.2.1 | pass | no | Vue text bindings. No `v-html` in `app/`. ADR-0072: no screen renders raw HTML. |
| V1.2.2 | pass | no | Same-origin paths and `URLSearchParams` (`app/components/RideCsvExport.vue`, `server/modules/locations/infrastructure/navigation-link.ts`). Tool document links: question 3. |
| V1.2.3 | pass | no | No string-built script in `app/`. JSON responses go through the framework. |
| V1.2.4 | pass | no | Drizzle `sql` templates and `execute`. `sql.raw` in `db/` embeds compile-time enums, not request input. |
| V1.2.5 | pass | no | `child_process` is in scripts, hooks, and tests, not in a request handler. |
| V1.3.1 | n/a | no | No HTML editor and no stored HTML. Notes use a text area (`app/components/ClientNote.vue`). |
| V1.3.2 | pass | no | No `eval`, `new Function`, or `vm` under `server/` or `app/`. |
| V1.5.1 | n/a | no | No XML parser under `server/` or `app/`. |

### V2 Validation and Business Logic

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V2.1.1 | pass | no | The rules are the Zod schemas in `shared/` (`shared/transfer.ts`, `shared/invitation.ts`, `shared/ride-export.ts`) and `parseAppEnv` in `server/core/index.ts`. |
| V2.2.1 | pass | no | `strictObject` and `safeParse` on Transfer create and correct, Ride assign, invitations, and the export query (`shared/transfer.ts`, `shared/invitation.ts`, `shared/ride-export.ts`). |
| V2.2.2 | pass | no | Routes parse inside the server write path (`withOfficeWrite` on the Transfer commands). The browser checks are repeated on the server (`assertPassword` on invitation accept, `server/modules/tenancy/infrastructure/invitation.ts`). |
| V2.3.1 | pass | no | Ride states in `shared/transfer.ts` and conditional updates that match the current state (`server/modules/transfers/infrastructure/assign.ts`, `accept.ts`). Invitation accept checks a usable invite before it creates a member (`server/modules/tenancy/infrastructure/invitation.ts`). |

### V3 Web Frontend Security

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V3.2.1 | fix (T9) | yes, for `frame-ancestors` only | The Ride CSV sets `content-type: text/csv; charset=utf-8` and `content-disposition: attachment` (`server/api/transfers/export.get.ts`, `server/api/transfers-export.rls.test.ts`). Uncaught errors are JSON (`server/error.ts`). There is no `nosniff` and no Content-Security-Policy, including no `frame-ancestors 'none'` (ADR-0072). The owner rated `frame-ancestors` a blocker and the rest of this header set not a blocker. |
| V3.2.2 | pass | no | No `v-html`. `innerHTML` appears only in a test that expects it to be absent. |
| V3.3.1 | pass | no | `useSecureCookies` when `NODE_ENV` is `production`, `httpOnly`, `sameSite: 'lax'` (`createAuth` in `server/modules/tenancy/infrastructure/auth.ts`). `tenant-session.rls.test.ts` expects the `__Secure-` prefix, `Secure`, `HttpOnly`, and `SameSite=Lax`. Development omits `Secure` on purpose. |
| V3.4.1 | fix (T9) | yes | No `Strict-Transport-Security` in `nuxt.config.ts` or a server plugin. ADR-0072 records the absence. Point 5. |
| V3.4.2 | pass | no | No reflected `Access-Control-Allow-Origin`. `e2e/signed-out-pages.spec.ts` expects an empty allow-origin on a cross-origin script request. |
| V3.5.1 | pass | no | `disableOriginCheck: false` in `createAuth`. `tenant-session.rls.test.ts` (`signing out from a foreign origin`) expects 403. Session cookies are `SameSite=Lax`. Tenant mutations use `application/json`. |
| V3.5.2 | pass | no | The app does not rely on a CORS preflight as its only control. The origin check above covers auth, and tenant routes send no allow-origin. |
| V3.5.3 | pass | no | Handlers under `server/api/**/*.get.ts` read or download. Mutations are `post`, `patch`, or `delete`. |

### V4 API and Web Service

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V4.1.1 | pass | no | CSV charset as in V3.2.1. Error bodies are `application/json` (`server/error.ts`). HTML is the server render. JSON's charset is the media type's own UTF-8. |
| V4.4.1 | n/a | no | No WebSocket endpoint and no `ws:` URL under `server/` or `app/`. |

### V5 File Handling

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V5.2.1 | n/a | no | No multipart reader under `server/api/`. The legacy catalogue import is an operator script, not a route. |
| V5.2.2 | n/a | no | Same place. No uploaded file is used for a business or security decision. |
| V5.3.1 | n/a | no | `public/` holds `manifest.webmanifest` and `sw.js` only. |
| V5.3.2 | n/a | no | No route under `server/api/` builds a filesystem path from a user-supplied file name. |

### V6 Authentication

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V6.1.1 | pass | no | `docs/agents/working-rules.md` (Sign-in): 3 requests per 10 seconds on email sign-in, cookie flags, one failure message except 429. ADR-0042 and ADR-0072: the same window on invitation accept, counters in memory, one app instance, no account lock. The proxy gap is V6.3.1, not a missing document. |
| V6.2.1 | pass | no | `passwordLengthLimits` in `shared/invitation.ts`: minimum 8, maximum 128. `createAuth` sets `minPasswordLength` from that rule. |
| V6.2.2 | pass | no | `app/pages/profile.vue` and `ChangePasswordForm.vue` post to the auth change-password route. `e2e/settings-profile.spec.ts`. |
| V6.2.3 | pass | no | The change form sends `currentPassword` and `newPassword`. Reset is a separate token flow (`app/pages/reset-password.vue`) and is not the change. `password-change.rls.test.ts`. |
| V6.2.4 | fix (T7) | yes | No common-password check in `assertPassword`, `createAuth`, password reset, or the operator scripts `tenant:create`, `superadmin:create`, and `superadmin:password`. ADR-0072 records the list of 10,000. Point 5. |
| V6.2.5 | pass | no | `passwordLengthRule` in `shared/invitation.ts` checks length only. |
| V6.2.6 | pass | no | `type="password"` on `app/pages/index.vue`, `app/pages/accept-invite.vue`, `app/components/ChangePasswordForm.vue`, and `app/pages/reset-password.vue`. There is no reveal toggle. |
| V6.2.7 | pass | no | Those same fields set autocomplete to `current-password` or `new-password`. No paste handler under `app/`. |
| V6.2.8 | pass | no | The accept schema takes the password with `z.string().min(1)` and does not trim it. Hashing is Better Auth. No app code lowercases or cuts the password before the hash. |
| V6.3.1 | fix (T6) | yes | The numbers match V6.1.1 (`signInRateLimit`, `acceptAttemptLimit` in `server/modules/tenancy/infrastructure/auth.ts`). Invitation accept keys the limit with `getRequestIP` (`server/api/invitations/accept.post.ts`). Nothing sets trusted proxies, so behind the reverse proxy the sign-in limit can fall into one shared counter (ADR-0072). Point 5. |
| V6.3.2 | pass | no | `disableSignUp: true` in `createAuth`. `tenant-session.rls.test.ts` expects the sign-up endpoint to be disabled. There is no built-in admin account. The demo-seed hole is the T8 row in the blocker table, not a default account in the shipped app. |
| V6.4.1 | pass | no | Invitation ids are random UUIDs, expire (`invitationExpiresIn` in `createAuth`), and accept once (`usable` in `invitation.ts`). The person chooses the password at accept. Reset tokens expire, are stored hashed (ADR-0044, `server/modules/tenancy/infrastructure/password-reset.ts`), and are single use. Operator scripts take a password from the operator; they do not generate one. |
| V6.4.2 | pass | no | No password hint and no secret question. |

### V7 Session Management

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V7.2.1 | pass | no | `actorFromSession` calls `getSession` on the server (`server/modules/tenancy/infrastructure/session.ts`). |
| V7.2.2 | pass | no | Sessions are database rows (`auth.session`), not a static API key. |
| V7.2.3 | pass | no | Better Auth 1.7.30 sets the session token with `generateId(32)` (`dist/db/internal-adapter.mjs`): 32 characters from a 62-character alphabet, filled with `crypto.getRandomValues`. The app does not replace that generator. `advanced.database.generateId` in `createAuth` overrides record ids only. |
| V7.2.4 | pass | no | Sign-in inserts a new session row (`databaseHooks.session.create` in `createAuth`) with a new token. Password reset deletes the presented session (`delete from auth.session where token = $1` in `auth.ts`). Other devices stay signed in until logout, expiry, password change (`revokeOtherSessions` on the change form), or member removal. That is outside this requirement. |
| V7.4.1 | pass | no | Sign-out is the auth route, which deletes the server session. `disableSessionRefresh: true` (ADR-0057). `memberLifetime` in `session.ts` deletes a session past its cap. |
| V7.4.2 | pass | no | `removeMember` deletes `auth.session` for that user and Tenant. There is no separate "disable this user" that leaves the account in place. Question 1 covers Tenant suspension and Superadmin revoke, which are not a disabled user account. |

### V8 Authorization

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V8.1.1 | pass | no | `docs/adr/0011-tenant-session.md`, AGENTS.md, `docs/agents/working-rules.md`, and `docs/adr/0050-worker-mail-loaders.md`. The current checks live in each module's access file, for example `server/modules/clients/infrastructure/client-access.ts`. |
| V8.2.1 | fix (T2, then T3 to T5) | no | Five checks refuse only the Driver: `officeOnly` in `client-access.ts`, `driver-access.ts`, `vehicle-access.ts`, and `roster-access.ts`, and `listMembers` in `session.ts` (`actor.role === 'driver'`). Many readers exported from a module `index.ts` take a tenant transaction and no Actor, including `loadClient`, `loadLocation`, `loadVehicle`, `loadActivePartnerIds`, and `loadTenantSettings`. ADR-0050 is the target. Not a blocker, per the rule note above. |
| V8.2.2 | fix (T1) | yes | Row security is on and forced, and every `app` base table has `tenant_id` (the catalogue test). The migration check above is the gap: policy shape, `PUBLIC`, the `DELETE` list, the test map, `invoicing_create_gate`, the `invoices` write, and `DELETE` on `tenant_settings`. Point 1. The tenant id is set from the session (`openTenantSession` in `server/core/infrastructure.ts`). |
| V8.3.1 | pass | no | `withTenantFromSession` in `server/modules/tenancy/infrastructure/session.ts` reads the actor from the session. UI hiding is not the check. |

### V9 Self-contained Tokens

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V9.1.1 | n/a | no | No JWT library in application code. Sessions are database reference tokens. Invitation and reset bearers are random references; the reset token is stored hashed (ADR-0044). |
| V9.1.2 | n/a | no | Same place as V9.1.1. There is no algorithm list because the app accepts no self-contained token. |
| V9.1.3 | n/a | no | Same place as V9.1.1. No token header supplies a key. |
| V9.2.1 | n/a | no | Expiry is a database timestamp on `auth.session`, `auth.invitation`, and the reset row (`password-reset.ts`), not a claim inside a token. |

### V10 OAuth and OIDC

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V10.4.1 | n/a | no | Email and password only. `createAuth` sets no social provider and the app is not an authorization server. |
| V10.4.2 | n/a | no | No authorization code in `createAuth` (`server/modules/tenancy/infrastructure/auth.ts`). |
| V10.4.3 | n/a | no | Same place as V10.4.2. |
| V10.4.4 | n/a | no | Same place. No grant type is enabled. Implicit and password grants are not configured. |
| V10.4.5 | n/a | no | No refresh token in `createAuth`. Session lifetime is the database row (ADR-0057). |

### V11 Cryptography

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V11.3.1 | pass | no | The invoicing token uses `aes-256-gcm` (`server/modules/invoicing/domain/token-cipher.ts`). No ECB and no PKCS#1 v1.5 in application code. |
| V11.3.2 | pass | no | Same file: a 12-byte nonce from `randomBytes` and an auth tag. The Tenant id is associated data. |
| V11.4.1 | pass | no | Passwords use Better Auth's scrypt (`node_modules/better-auth/dist/crypto/password.mjs`). Reset identifiers are SHA-256 (`password-reset.ts`). No MD5 or SHA-1 for a security purpose in application code. |

### V12 Secure Communication

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V12.1.1 | n/a | no | `parseAppEnv` (`server/core/index.ts`) and the `Dockerfile` set no TLS minimum. Question 2. |
| V12.2.1 | fix (T8) | yes | `parseAppEnv` in `server/core/index.ts` accepts any URL for the auth base, including `http:`, and accepts `INVOICING=fake` with no production refusal. ADR-0043 records the planned boot refusals. Point 4. The migrate URL is the same ticket and the same rule: it is not a field of `parseAppEnv`, and boot does not refuse it when it is present in the environment. |
| V12.2.2 | n/a | no | No certificate configuration in the `Dockerfile` or `parseAppEnv`. Question 2. |

### V13 Configuration

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V13.4.1 | pass | no | `.dockerignore` excludes `.git`. The runtime stage of the `Dockerfile` copies the build output, not the source tree. |

### V14 Data Protection

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V14.2.1 | pass | no | The invitation bearer is in the URL fragment (ADR-0013, `shared/invite-link.ts`). The reset bearer is in the fragment (ADR-0042, ADR-0044, `shared/reset-link.ts`). The fragment is not sent on the request. Accept and reset post the secret in the body. The reset callback GET returns 404 (`auth.ts`). The Ride export query is the range and the view, with the session cookie (`parseRideExportQuery` in `shared/ride-export.ts`). |
| V14.3.1 | pass | no | Sign-out posts to the auth sign-out route (`app/composables/session-shell.ts`). The session cookie is `httpOnly`. Sign-out clears the transfer draft. Theme and list preferences in `localStorage` are not session secrets (ADR-0038, ADR-0064). |

### V15 Secure Coding and Architecture

| Id | Status | Blocker | Evidence |
| --- | --- | --- | --- |
| V15.1.1 | pass | no | `CHARTER.md` (Dependencies): `pnpm audit --audit-level=high` fails the build, and dependency update pull requests are weekly for npm and the CI actions. |
| V15.2.1 | fix (T10) | no | CI runs `pnpm audit --audit-level=high` (`.github/workflows/ci.yml`), so a high finding fails the build. The weekly pull requests are not configured: there is no `dependabot.yml` and no other update bot. Not a blocker. The secrets inventory, the leak runbook, and the preview checklist are the same ticket and are absent (`docs/ops/` has no inventory). |
| V15.3.1 | pass | no | Invoicing settings return whether a token is set and the last four characters, not the token (`server/api/invoicing-settings.get.ts`, `invoicing-settings.rls.test.ts`). `memberSchema` in `shared/member.ts` has no password hash. |

## What is already ticketed, and not a blocker

T2 to T5, the rest of T9 (`nosniff`, referrer policy, permissions policy, and the baseline CSP beyond `frame-ancestors`), and T10. See the rule at the top. R2 moves each row from fix to pass only when that ticket is merged.
