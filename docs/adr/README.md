# Architecture Decision Records

Hard-to-reverse decisions are recorded here, one file per decision: `NNNN-short-title.md` (e.g. `0001-multi-tenancy.md`).

## Format (Michael Nygard)

Each ADR has a title, a status, and three sections:

- **Context** — the forces at play: the problem, constraints, and options considered.
- **Decision** — what we decided, stated in full sentences ("We will …").
- **Consequences** — what becomes easier or harder as a result, good and bad.

Status: `proposed` → `accepted` (or `rejected`); later `deprecated` or `superseded by ADR-NNNN`. ADRs are written via grill-with-docs; an accepted ADR is not edited, it is superseded.

## Index

| ADR | Title | Status |
| --- | --- | --- |
| ADR-0001 | Multi-tenancy: Better Auth organizations + `tenant_id` + Postgres RLS | accepted |
| ADR-0002 | PostgreSQL + Drizzle | accepted |
| ADR-0003 | Channels and external references | accepted; partially superseded by ADR-0035 |
| ADR-0004 | Job queue: pg-boss on Postgres | accepted |
| ADR-0005 | Ride states | accepted; partially superseded by ADR-0008 and ADR-0048 |
| ADR-0006 | Driver acceptance | accepted; partially superseded by ADR-0008 |
| ADR-0007 | No-show | accepted; partially superseded by ADR-0058 |
| ADR-0008 | Office acceptance, confirmed by phone | accepted; partially superseded by ADR-0065 |
| ADR-0009 | Driver sees the price when payment is cash | accepted; partially superseded by ADR-0054 |
| ADR-0010 | Re-acceptance after the pickup, the places, or the flight change | accepted; partially superseded by ADR-0058 |
| ADR-0011 | Tenant session, grant-walled roles, and the member read | accepted; partially superseded by ADR-0014 |
| ADR-0012 | Logging, redaction, and error responses | accepted |
| ADR-0013 | Invitation email and the accept path | accepted; partially superseded by ADR-0037 and ADR-0045 |
| ADR-0014 | Append-only audit log | accepted; partially superseded by ADR-0015 and ADR-0019 |
| ADR-0015 | Settings changes in the audit log | accepted; partially superseded by ADR-0025 and ADR-0051 |
| ADR-0016 | UI: Nuxt UI + Tailwind v4 | accepted; partially superseded by ADR-0038 and ADR-0040 |
| ADR-0017 | A Client keeps its name off the audit log | accepted |
| ADR-0018 | Module boundaries | accepted; partially superseded by ADR-0033 |
| ADR-0019 | Superadmin | accepted; partially superseded by ADR-0057 |
| ADR-0020 | Invoice to agency is a recorded payment | accepted; partially superseded by ADR-0033 and ADR-0054 |
| ADR-0021 | Operational day | accepted; partially superseded by ADR-0025 |
| ADR-0022 | In progress is not a Ride state | accepted |
| ADR-0023 | Unassigned alarm | accepted; partially superseded by ADR-0039 |
| ADR-0024 | One office home read | accepted; partially superseded by ADR-0039 and ADR-0062 |
| ADR-0025 | Operational-day start | accepted |
| ADR-0026 | Driver work-order email | accepted; partially superseded by ADR-0045, ADR-0054, and ADR-0058 |
| ADR-0027 | Unclosed mark | accepted; partially superseded by ADR-0039 and ADR-0055 |
| ADR-0028 | Live flight | accepted; partially superseded by ADR-0055 and ADR-0070 |
| ADR-0029 | Ride occupation | accepted; partially superseded by ADR-0034 and ADR-0058 |
| ADR-0030 | Landing alarm | superseded by ADR-0055 |
| ADR-0031 | Maps for Locations behind a port | accepted; partially superseded by ADR-0052, ADR-0061, and ADR-0063 |
| ADR-0032 | Board warnings are derived on read | accepted |
| ADR-0033 | v1 scope: price list, invoices through a provider, Client card, and Partner record | accepted; partially superseded by ADR-0070 |
| ADR-0034 | Capacity as a module | accepted; partially superseded by ADR-0058 and ADR-0059 |
| ADR-0035 | Idempotent manual entry, and reactions to a change without an event log | accepted |
| ADR-0036 | The Transfer is the order, and who owns the v1 modules | accepted; partially superseded by ADR-0051 |
| ADR-0037 | Console mailer on preview | accepted; partially superseded by ADR-0042 |
| ADR-0038 | Office and driver UI: layouts, navigation, and density | accepted; partially superseded by ADR-0041, ADR-0042, ADR-0055, ADR-0056, ADR-0058, ADR-0060, ADR-0064, and ADR-0071 |
| ADR-0039 | Urgent and warning tiers, and live refresh | accepted; partially superseded by ADR-0045, ADR-0046, ADR-0051, ADR-0055, ADR-0062, and ADR-0070 |
| ADR-0040 | Theme tokens and contrast rules | accepted |
| ADR-0041 | Revoke a pending invitation | accepted |
| ADR-0042 | Password change and password reset | accepted; partially superseded by ADR-0044 and ADR-0069 |
| ADR-0043 | Preview is `DEPLOY_ENV`, not a second `NODE_ENV` | accepted; note of 15 December 2026 |
| ADR-0044 | Hashed reset identifiers | accepted |
| ADR-0045 | Mail outbox with retries | accepted |
| ADR-0046 | Refuse a stale save | accepted; partially superseded by ADR-0054 |
| ADR-0047 | Invitation outbox entry after the Better Auth commit | accepted |
| ADR-0048 | A Ride handed off to a Partner | accepted; partially superseded by ADR-0055 |
| ADR-0049 | Client card and Partner record | accepted |
| ADR-0050 | Worker mail loaders check no role | accepted; updated 15 December 2026 |
| ADR-0051 | Invoices through the current tool in v1 | accepted; partially superseded by ADR-0053 and ADR-0054 |
| ADR-0052 | Maps Embed from the stored place id | accepted; partially superseded by ADR-0058 |
| ADR-0053 | A Transfer whose Price is 0 is never invoiced | accepted |
| ADR-0054 | An extra vehicle linked to its main Transfer | accepted |
| ADR-0055 | Unclosed mark follows the occupied end | accepted; partially superseded by ADR-0058 and ADR-0062 |
| ADR-0056 | Tenant gate, switch, and the per-Tenant draft | accepted |
| ADR-0057 | Office and driver session lengths | accepted |
| ADR-0058 | Stops and an escort on one Transfer | accepted |
| ADR-0059 | A Vehicle seat count and a passenger warning | accepted |
| ADR-0060 | Transfer day header: view, filters, and tools | accepted |
| ADR-0061 | Pick a place by its name or its address | accepted |
| ADR-0062 | Partner confirmation of a handed-off Ride | accepted; partially superseded by ADR-0065 |
| ADR-0063 | Operating area bias for place suggestions | accepted |
| ADR-0064 | Transfer list: remembered filters and what the counts follow | accepted |
| ADR-0065 | Accept by phone names the Driver the office called | accepted |
| ADR-0066 | One-time import of a Tenant's legacy catalogue | accepted |
| ADR-0067 | The legacy export and the import's staging data outside the database | accepted |
| ADR-0068 | People in a Tenant in v1, and releasing the Rides of a driver who leaves | accepted; partially superseded by ADR-0069 |
| ADR-0069 | Password reset while a pending invitation is open | accepted |
| ADR-0070 | Live flight status from a public arrivals page in v1 | accepted |
| ADR-0071 | The price list v1 minimum | accepted |
| ADR-0072 | Pre-pilot security gate: trusted proxies, common passwords, and a baseline CSP | accepted |
| ADR-0073 | Clearing a roster cell deletes the row | accepted |
