# Clearing a roster cell deletes the row

Status: accepted

The owner confirmed this on 15 December 2026, in the grill of step 34 of #206, the pre-pilot security gate. ADR-0011 and ADR-0014 stand.

## Context

AGENTS.md allows no `DELETE` grant on a tenant table unless an ADR says so. Migration `0015_roster.sql` grants `transferpro_app` `DELETE` on `app.roster`, with only a comment as its reason: clearing a day deletes the row. No ADR named that grant. The app uses it: clearing a roster cell deletes the row (`server/modules/roster/infrastructure/roster.ts`) and appends `roster.cleared` in the same transaction.

The gate's RLS catalogue keeps a fixed list of the tables on which the app role may delete, and each entry names its ADR. `roster` needed one.

The alternative was a soft clear: a `cleared_at` column, with every roster read skipping cleared rows. That adds a column and changes behaviour, and it would keep a row that says nothing the audit entry does not already say.

## Decision

The app role keeps `DELETE` on `app.roster`. Clearing a roster cell deletes its row. The row is one Driver's Vehicle for one calendar date and nothing refers to it. The `roster.cleared` audit entry keeps the date, the Driver id, and the Vehicle id, so the audit log still holds what the cell was. There is no restrictive delete policy. RLS limits the delete to the Tenant's own rows, as with every other write.

## Consequences

A cleared cell leaves no roster row. The only record that it was set is the audit log. A later need for roster history, such as "who drove which Vehicle last month" from the roster itself, needs a new record.
