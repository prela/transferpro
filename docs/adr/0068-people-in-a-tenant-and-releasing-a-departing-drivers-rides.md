# People in a Tenant in v1, and releasing the Rides of a driver who leaves

Status: accepted; partially superseded by ADR-0069

The owner accepted this on 12 December 2026, in the decisions on #600. It supersedes no ADR. ADR-0011, ADR-0013, ADR-0041, ADR-0047, ADR-0056, and ADR-0066 stand. ADR-0042 stands except the eligibility sentence, which ADR-0069 supersedes. It changes the Driver entry in `GLOSSARY.md`.

## Context

Issue #600 asks how a Tenant owner adds and manages people in v1 without a developer: office staff and drivers. The pilot starts on 7 January 2027 and the code freeze is 18 December 2026.

The code already covers most of it. An admin invites by email, with the copyable link as the fallback, and picks the role admin, dispatcher, or driver. An admin changes a member's role, removes a member, and revokes a pending invitation. Removal deletes that member's sessions in the Tenant. The last admin cannot be demoted or removed, and an admin cannot change or remove themselves. The invitation flow was tried on preview and works.

One gap carries real risk. A Driver may be linked to a member whose role is driver. Today, removing that member or changing their role away from driver leaves the Driver's Rides assigned. A Ride assigned in June for the season can then look covered for months while nobody can see it on a phone, and nobody shows up. The office instructions alone do not close that gap.

Removal and the role change run on the auth pool inside one locked admin transaction. The auth role has no grant on schema `app`, so the Rides and the Driver cannot change in that same transaction (ADR-0011). ADR-0047 already orders an auth step and an app step as two transactions.

## Decision

### Who signs in, and how

- The existing invitation flow is the v1 way to add people. There is no temporary password, no account without an email, and no admin who sets or resets a member's password.
- One person, one email, for everyone who signs in. A shared address for two people is not allowed. A person holds one membership in a Tenant with one role (ADR-0056).
- A driver with no email is a Driver without an account. The office assigns the Ride, records acceptance by phone (ADR-0065), and closes the Ride.
- An office person who also drives holds an office membership, and as a driver is a Driver without an account.
- A forgotten password is reset only by the member, by email (ADR-0042). A former member who is invited again and has forgotten the password is invited on another address. A driver with no other address opens a new free mailbox, and the admin invites that. A manual change in the production database is a last resort that only the owner makes, outside the app, never an agent.
- Only an admin invites, changes a role, removes a member, and revokes an invitation. The last-admin guard and the no-self-change rule stay. The office instructions advise every Tenant to keep two admins.
- Linking a new driver stays four steps: the office enters the Driver, the admin invites the email with the role driver, the driver accepts, and the office picks that member under "Račun" on the Driver. A driver who reports an empty list while the Driver shows no account is the sign that the last step is missing.

### Releasing the Rides of a driver who leaves

The trigger is the event, never the state. Removing a member whose role is driver, or changing that member's role from driver to admin or dispatcher, releases the Rides of the Driver linked to that member. A Driver that has no linked member never triggers a release; such Drivers are normal.

The release runs first, in one app transaction:

- Every Ride of that Driver in `assigned` or `accepted` whose pickup is later than the moment the transaction runs goes back to `unassigned`. Its Driver and Vehicle are cleared and its Transfer version moves on, as a manual clear does. Rides whose pickup has passed stay on the Driver for the office to close.
- The link to the member is removed. On removal, the Driver's email is cleared as well. On a role change, the email stays. The Driver is not archived.
- On a role change, a `no_longer_yours` work order is recorded in the mail outbox for each released Ride. On removal, nothing is sent and nothing is recorded in the outbox.

The removal or the role change then runs, in the existing locked auth transaction, with its guards and its session deletion unchanged.

A refused request releases nothing. The release starts only after the admin session, the Tenant, and the target member's current role have been checked. A role change from driver to driver is not a change.

Audit uses existing actions only: `ride.cleared` for each released Ride, `driver.field_changed` with the field names, then `member.removed` or `member.role_changed`. The actor of every entry is the admin.

The confirmation dialog for removal, and for a role change away from driver, says in general words that the member's future Rides will be released. It does not count them first. After the action, the office sees how many Rides were released.

## Considered options

- **Instructions only.** The office reassigns the Rides and unlinks the Driver by hand after removing a driver. Rejected: a missed step leaves a Ride that looks covered for months.
- **Remove first, release afterwards.** Rejected: when the release fails, the Rides stay assigned to someone who is gone, nothing on Home shows it, and a retry finds no member to act on.
- **A warning derived on read, then a periodic job and a stored mark.** Rejected in favour of the release itself. With the release first, nothing is left for a job to repair.
- **The invitation page sets a new password on an existing account.** Rejected: the admin holds the copyable link, so whoever has the link could take over the account, including one that belongs to another Tenant.
- **Link a Driver to a member automatically when the emails match.** Rejected: a matching email can create the wrong link.
- **A default backup admin account in every Tenant.** Rejected: a standing dormant account with full rights is a back door or a shared password, and it breaks one person, one email.

## Consequences

When the auth step fails after the release, the member stays and their Rides are already `unassigned`. Home lists every unassigned Ride under "Nedodijeljeno", whatever its date, so the office sees them. Repeating the action finds nothing left to release and finishes the removal or the role change.

A Ride whose pickup passes between the event and the release stays on the Driver for closing.

A released Ride carries no mark of its own. It reaches "Pozornost" only when the unassigned alarm starts, four hours before pickup. An automatic release differs from a manual clear in the audit log only by its actor and its time.

The Transfer version moves on for every released Ride, so an office editor still open on that Transfer gets the stale-save refusal and reloads.

On a role change, the dialog does not show the outcome of each mail. A mail that does not go out after the retries shows on Home under "Neuspjeli mail", as today. On removal, the cleared email means no later retry reaches the former driver either.

Until the release ships, the office instructions say: first reassign the Rides, then remove the link and the email on the Driver.

ADR-0069 records the follow-up: a person with a pending, unexpired invitation to an active Tenant can reset their password. That ADR supersedes the eligibility sentence of ADR-0042 and the sentence above that such a person is invited on another address.
