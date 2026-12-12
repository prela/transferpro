# Password reset while a pending invitation is open

Status: accepted

The owner decided this on 12 December 2026, in the grill of #600 (Q4-B). ADR-0068 named it as the follow-up. This supersedes the eligibility sentence of ADR-0042: "The account must have at least one membership in an active Tenant." It also supersedes the ADR-0068 sentence that a former member who is invited again and has forgotten the password is invited on another address.

## Context

A former member is invited again on the same address and has forgotten the password. The invitation page asks them to sign in. The self-service reset used to refuse them, because they have no membership in an active Tenant. The other paths were a new address, or a manual change in the production database that only the owner makes.

Setting a new password on the invitation page stays rejected, as ADR-0068 records. The admin holds the copyable link, so whoever has the link could take the account, including one that belongs to another Tenant. The invitation page does not gain a "forgot password" link. The person uses the reset that sign-in already shows.

## Decision

We will send the self-service reset to an account that has a membership in an active Tenant, as before, or whose email has a pending, unexpired invitation to an active Tenant. The email match ignores case.

Still refused: a Superadmin, even with an invitation; an account whose only invitations are revoked, expired, or accepted; an invitation to a deactivated Tenant; an account with neither. An archived Driver who is still a member is unchanged and still receives the mail.

The response stays the same for a known, an unknown, an ineligible, and a limited address, and it does not wait for the check or the send. The per-caller limit and the per-address hourly mail limit stay. The log outcomes stay `sent`, `send_failed`, `limited`, and `not_eligible`.

A successful reset does not accept the invitation and creates no membership. Accepting stays the existing sign-in on the invitation page.

## Consequences

A former member can set a new password, open the invitation again, sign in, and join. The reset mail still names no Tenant and carries no invitation id. An ineligible account still receives nothing. Better Auth may still store a token for an ineligible account; nobody receives it, and it expires in 60 minutes, as ADR-0042 already records.
