# The price list v1 minimum

Status: accepted

The owner confirmed the decisions on 14 December 2026, in the grill of #635 (step 24 of #206). This record partially supersedes ADR-0038; the sentence is named below. ADR-0033, ADR-0036, ADR-0051, ADR-0052, ADR-0053, ADR-0054, ADR-0058, ADR-0059, ADR-0066, and ADR-0067 stand.

## Context

ADR-0033 brings a price list into v1: it suggests the Price of a Transfer, the office may override it by hand, and the Price is stored on the Transfer as a snapshot. It left to this step what an article is, zones, a price per Client or Partner, and the return journey. ADR-0036 gives `price-list` the price list, the zones, and the lookup, lets it hold which zone a Location is in, and keeps it ignorant of Transfers. ADR-0051 makes the Price the gross amount the Client pays, at the VAT rate of the invoicing settings, 25 to start. On 13 December 2026 the owner decided, for #31, that the office types the Price, that it reaches the invoice unchanged, and that it is locked once invoiced.

The pilot Tenant charges a fixed amount per named route and vehicle, the same in both directions and the same all year, in a list of a few rows. It prices a vehicle by what the Client orders, not by its seats: a four-seat car may be an ordinary estate car or a premium saloon, and a van may be a standard or a premium van. Those groups differ from one Tenant to the next. The ends of a named route are areas, such as a town, while the office picks a specific hotel or address as the Location. The pilot Tenant's VAT rate is 0 %. A return journey gets a discount and some Clients get special prices, but neither has a rule or an amount yet, and the add-ons have no amounts. The zones and the prices between them are still to be agreed between the owner and the pilot Tenant. A booking from the online booking channel carries its own total.

The model had no vehicle class. A Vehicle has a kind and a seat count (ADR-0059), and a Transfer has a passenger count and no vehicle field. The map gives no geometry (ADR-0052). The Transfer's Price is already an exact amount, required, and refused for change while the Transfer is invoiced (ADR-0051).

The alternatives were: routes keyed on pairs of Locations; a zone drawn on a map, or kept as a field of the Location; directed rows only; undirected pairs; a passenger band in place of the vehicle; a class on the price row alone, with the office choosing among the classes' prices; a class on the Vehicle with a mismatch warning at assignment, amending ADR-0059; a suggestion that fills the price field by itself; Client prices, a return discount, add-ons, and seasons in v1; and cutting the lookup from v1 to keep the code freeze of 18 December 2026.

## Decision

### Vehicle class

A vehicle class is a Tenant's name for what a Client orders and is priced by. `price-list` keeps the Tenant's catalogue of classes. A class has a name only, unique per Tenant among active classes, ignoring case. It has no seat count, no price, and no sort order; the list is alphabetical. It is archived, never deleted. An archived class keeps its rows and the Transfers that name it. It cannot be picked for a new Transfer or a correction, and its rows stop suggesting. As with an archived Location, a create or a correction that carries an archived class is refused even when the class is unchanged, including an extra vehicle that starts with its main Transfer's archived class, so the office first clears or changes it. A rename shows on every Transfer that names the class.

A Vehicle does not change: it has no class, and assignment compares none. ADR-0059 stands.

The term is Vehicle class, in Croatian Klasa vozila. "Vehicle group" is avoided, because a Group (Grupa) is a main Transfer and its extra vehicles (ADR-0054).

### Price zone

A price zone is a named list of Locations, held by `price-list`. Its name is unique per Tenant. A Location is in at most one zone. The zone is not a field of the Location, and Locations know nothing of zones (ADR-0036). A zone has no geometry. It has no archive in v1; a zone with no Locations matches nothing. Moving a Location to another zone updates its membership. Removing a Location from its zone deletes the membership row, so the app role is granted `DELETE` on the zone membership table, and on no other table of `price-list`. An archived Location keeps its membership.

The Tenant's Admin enters the zones as data, after the owner agrees them with the pilot Tenant. The raw price zones in part 1 of the staging set (ADR-0067) do not seed zones in v1.

### Price row

A price row holds a from-zone, a to-zone, a vehicle class, an amount, and a currency. The amount is an exact decimal with two places and is above 0; a free Transfer is typed by hand (ADR-0053). The currency is EUR and nothing else. The amount is a Price as ADR-0051 and `GLOSSARY.md` define it: what the Client pays, VAT included. A row from a zone to the same zone is allowed. A Tenant has one active row per from-zone, to-zone, and class. An edit overwrites the amount, and there is no price history. A row is archived, never deleted.

### The lookup

The lookup takes the start Location, the end Location, and the vehicle class. It ignores the Client, the passenger count, the pickup time, and stops (ADR-0058). In order:

1. When the start or the end Location has no zone, there is no price, and the explanation says which one.
2. When no class is chosen, there is no price.
3. An active row from the start zone to the end zone for the class gives its amount.
4. Otherwise, an active row from the end zone to the start zone for the class gives its amount, and the explanation says the reverse row was used.
5. Otherwise, there is no price.

One row therefore prices both directions, and a Tenant whose price differs by direction adds the reverse row. The explanation names the two zones, the class, and the amount, for example "Airport zone → Town Y, Estate car: 40.00 EUR (reverse row)", in Croatian or English. The same data always give the same result.

### The Transfer

A Transfer may name one vehicle class: the class the Client ordered. It is optional, and an existing Transfer keeps it empty. It is shown on the Transfer form and on the Ride detail. It is not on the board row, the Driver card, the work order, or the invoice line in v1. An extra vehicle starts with its main Transfer's class, which the office may change.

Changing the class is a Transfer correction, and its audit entry records the field name `vehicleClassId`. It sends no work order, does not return an accepted Ride to assigned, and does not end a Partner confirmation. The class stays editable on an invoiced Transfer, because ADR-0051 locks only the Client, the price, and the payment.

### The suggestion

The suggestion and its explanation stand beside the price field, with an action that applies the suggested amount. They never fill the field by themselves, on a new Transfer or on a correction. When there is no price, the form says the price list has none, and it is not an error. An invoiced Transfer offers no apply. An extra vehicle gets no suggestion, because its Price is 0 (ADR-0054). A main Transfer gets the suggestion for one vehicle, and the office corrects it for the group. A booking from the online booking channel is typed with the total its email carries; the lookup does not price it.

### The snapshot

The Transfer's existing Price is the snapshot. Neither the suggested amount nor the row it came from is stored. Changing or archiving a row, a zone, or a class never changes a stored Price.

### Not in v1

A price per Client or Partner, a return-journey discount, add-ons (a child seat, waiting past the airport wait, night), seasons and validity dates, passenger bands, a price by distance, zones seeded from the staging set, and a price-list import. The office types those Prices by hand.

### Roles and audit

An Admin and a Dispatcher can read the Cjenik screen under Katalozi (ADR-0038); only an Admin writes to it. The class picker and the lookup serve an Admin and a Dispatcher. A Driver gets 403 on every route of the price list.

The audit log records a class created, renamed, or archived; a zone created or renamed; a Location added to or removed from a zone, with the zone id and the Location id; and a row created, changed, or archived, with the row id and the field names. No entry holds a name or an amount.

### VAT

A Tenant whose VAT rate is 0 % needs nothing different from the price list, because its gross amount equals its net amount. The invoicing settings keep their default of 25. Provisioning the pilot Tenant (#206 step 37) sets its VAT rate to 0. Whether an invoice at 0 % from an issuer outside the VAT register needs a note of the exemption, and whether the current tool adds that note, joins the questions for the accountant in ADR-0051 and the checks of #206 step 28.

### Schedule

The lookup stays in v1 rather than being cut. The code freeze moves from 18 to 23 December 2026, with a check on 18 December: if the price-list data and lookup are not merged by then, a new date is proposed to the owner. The pilot stays on 7 January 2027.

### Superseded

ADR-0038: "Its basic fields are always shown: Client, date and time, from, to, guest, passengers, Client reference, payment, and price." The basic fields are Client, date and time, from, to, guest, passengers, vehicle class, Client reference, payment, and price.

## Consequences

A short list of rows covers the pilot Tenant: one per pair of zones and class, with the reverse direction for free. Every Location the office adds later, by the quick add included, has no zone and gets no suggestion until an Admin puts it in one. If the agreed zones turn out to be areas on a map rather than lists of places, this model does not fit, and that needs a new record.

The office sees which class the Client ordered, but nothing warns when the assigned Vehicle is of another kind, because a Vehicle has no class. A class rename also renames it on past Transfers.

The Cjenik shows only today's amounts. What was charged is the Price stored on each Transfer, which no change of the price list reaches.

The audit check lists the field names of a Transfer correction in SQL, so the migration that adds the class to the Transfer rewrites that check. Each audit action of the price list adds a case to it as well.

Client prices, a return discount, and add-ons are typed by hand, and nothing warns when the office forgets one. A VAT rate left at 25 for the pilot Tenant would carve VAT out of every invoice total, so the provisioning checklist carries it.

The later freeze leaves less time between it and the preview trial on 4 January 2027 for the security gate, the cut-over rehearsal, and provisioning. The zones, the classes, and the rows are data that the pilot Tenant's Admin enters before 7 January 2027, once the owner and the pilot Tenant have agreed the zones.
