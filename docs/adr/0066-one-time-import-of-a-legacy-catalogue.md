# One-time import of a Tenant's legacy catalogue

Status: proposed

This is a draft for the owner's review. The owner confirmed the decisions on 9 December 2026, in the grill of #611. It supersedes nothing. ADR-0011, ADR-0033, ADR-0035, ADR-0036, ADR-0049, ADR-0056, and ADR-0061 stand. ADR-0067 decides how the export and the import's staging data are kept outside the database. Nothing from it is repeated here.

## Context

The pilot Tenant moves from a legacy dispatch system and has one export of it: a sheet of bookings, a sheet of business partners, and a sheet of the people who booked. The pilot starts on 7 January 2027 and the code freezes on 18 December 2026. #206 lists a catalogue import as step 33 and allows cutting it.

The model has no place for much of what the export holds. A Location has a name, a kind, an address, an optional IATA code, and a place reference (ADR-0031, ADR-0061). A Client has a name and a kind, and its card holds contact persons, one Client note, and billing details (ADR-0049, ADR-0051). A Partner is a subcontractor. There is no price list module, no field for a guest's or a host's contact, and no record of who receives guests at an accommodation.

Nothing imported can be taken back. A Location and a Partner can only be archived, and a Client can be neither archived nor deleted. No name is unique in a Tenant, so a second record of the same name is created without an error. The office routes write one record per request, with no transaction across records.

The alternatives were: start clean with no import; import the bookings as Transfers; a script that writes to the database with the owner role, as the provisioning scripts do; a new way for a script to open a Tenant session, which would amend ADR-0011; a migration for a legacy key or an "imported" mark; a new audit action; a zone or a host contact as a new field on the Location; hosts as Clients of kind hotel with contact persons; one Location per accommodation regardless of address; a review that blocks the import until every pair has a verdict; and a rehearsal with the real export on preview.

### Words used in this record

- **Legacy system**: the dispatch tool the pilot Tenant used before. **Export**: the one file taken from it.
- **Business-partner sheet**: the export's sheet of companies. **Accommodation**: the export's word for where a guest stays.
- **Price zone**: the export's "zone", an area that a price depends on.
- **Host**: see `GLOSSARY.md`.
- **Review list** and **verdict**: a list the import produces for a person to judge, and that person's answer for one row.
- **Staging set**: what the import keeps outside the database (ADR-0067).
- **Pilot Tenant**: the first Tenant. **Rehearsal Tenant**: a Tenant on preview that exists only for the rehearsal.

Three words of the export collide with `GLOSSARY.md`:

1. A business partner of the export is not a Partner. A row becomes a Client, a Partner, or both, by a verdict.
2. A zone of the export is a price zone. It is not the word "zone" that the glossary avoids for the Operating area.
3. The online booking channel is an outside platform that sends bookings. It is not a Channel. `channel` stays `manual`, with no migration (ADR-0035).

## Decision

### What is imported

The import creates Locations and records from the business-partner sheet, and nothing else. It creates no Transfer, Ride, Driver, Vehicle, contact person, or price. The office types Drivers and Vehicles by hand when the pilot Tenant is set up.

The source is the one export, whole, cancelled bookings included. No export of earlier years and no fresher export is requested. A Location that is missing after the import is added with the quick add.

The pilot runs two issuing companies. The import goes into one Tenant, and the target Tenant is a parameter of the script. Rides of the second issuer are never invoiced through Transferpro, because the invoice would leave under the wrong issuer.

### Locations

1. One Location per pair of accommodation and address. The name is the accommodation's name and the address is the address. A booking with no accommodation becomes a Location whose name is the address. Several accommodations at one address stay separate Locations.
2. An accommodation gets the kind `hotel`, and a row with no accommodation gets `address`. The label "Hotel" on an apartment is accepted. Splitting hotels from apartments waits for the grill on places of interest.
3. The script never creates a Location of kind `airport`. The office enters the airport by hand before the import, with its IATA code. The script finds it by that code and maps the export's spellings of the airport onto it. If it is not there, the import stops.
4. The script merges on its own only pairs whose name and address are equal after normalisation of case, diacritics, punctuation, and whitespace. The most frequent spelling survives, and on a tie the one from the most recent booking. Every other merge needs a verdict that names the surviving name and address. A pair with no verdict stays two Locations. Pairs that differ only by a number stay separate and are listed for information.
5. One accommodation name with several addresses needs a verdict: one place, or different places with the names the reviewer writes. With no verdict, the script adds the part of the address before the first comma to each name in the group, and the whole address if the names are still equal. After the import no two imported Locations share a name.
6. The review does not block the import. The import runs with the verdicts that exist on that day.
7. The script never calls the maps port. Provider, place reference, and check time stay empty, and a Location gets a reference only by a later human pick (ADR-0061). The import runs with `MAPS=none`.
8. Price zones are not imported. Nothing about a zone is written to the database or into a Location's text. The raw value waits in the staging set for the price-list grill.

### Clients and Partners

1. A row of the business-partner sheet that has a booking in the export enters without a verdict, as a Client of kind agency unless a verdict says otherwise. Every other row enters only by a verdict. A row with no verdict is not imported.
2. A verdict that lets a row in names what it becomes: a Client with a kind, a Partner, or both. A verdict without that stops the import. The export's own business or consumer mark is not used.
3. The company behind the online booking channel is one Client of kind agency, named on every Transfer from that channel. The guest stays a name on the Transfer.
4. Billing details are written only for a Client of kind agency or hotel whose row is complete and whose OIB passes the check. The legal name is the row's name, the country is HR, the address is the street, the postcode, and the town, the VAT id is empty, and the guest-name flag is off. Any other row enters as a Client with no billing details and gets a line in the report.
5. A Client has no phone or email of its own (ADR-0049). The script writes the payment term, the billing email, and the phone as fixed labelled lines in the Client note. It creates no contact person, because the sheet names no person.
6. For a Partner, the phone and the email go into the Partner's own fields, the operational email when there is one and the billing email otherwise. The payment term goes into the Partner's note.

### Office instructions

For what the import does not bring, the office follows separate working instructions, which are kept outside this repo.

### The write path

The script is an HTTP client of the existing office routes. It signs in as a Member of the target Tenant and sends the expected-Tenant claim of ADR-0056 with every request. It adds no route and no migration, and it never opens a database connection. Its `package.json` entry loads no env file.

The one change to app code is an export: the tenancy module exports the fixed id of the demo Tenant, which already exists, so the preflight can refuse that Tenant.

### The operator

The operator runs the import with their own named account, in the role Dispatcher. A shared account or another person's password is never used. The email and the password come through the existing terminal prompt. They are never an argument, an environment variable, or a file. The session cookie lives only in process memory. The script signs out at the end, on an error, and on an interrupt, and a resume signs in again.

The operator's account is a Member of the target Tenant only, on preview and on production. A fresh session of a person with more than one membership has no active Tenant (ADR-0056). The script neither chooses nor switches the active Tenant, so such a session is a stop.

Before the first write the script prints the active Tenant's name and the role, and waits for a confirmation.

An account that exists only for the import is removed by the pilot Tenant's Admin once the import is verified. Whether the owner holds a standing account in the pilot Tenant is decided with provisioning (#206 step 37), not here. Sign-in has no second factor today. If one is added, the script's sign-in needs a new decision.

### Requests

Requests go one at a time, with a short fixed pause. The script retries, a bounded number of times, only on 429, 502, 503, and 504, and honours `Retry-After`. When the answer to a create is lost, it first checks whether the record exists. Every other error stops the run at once, with a sign-out and the report.

### Modes

The script has three modes here. ADR-0067 adds a fourth, which generates the invented export.

- **List**: produces the review lists. No sign-in and no write.
- **Check**: signs in, reads, and builds the whole plan. No write.
- **Import**: runs the whole check first, in the same process, and writes only when the check has no stop.

The plan is every request the import would send. Each one is checked with the route's own schema before the first write.

### Stops and report lines

Every finding is a stop or a report line. There is no third class.

A stop means that nothing is written:

- the airport is not found by its IATA code;
- a verdict is invalid, or a review list no longer matches the export and the rules it was made from;
- a planned record breaks a limit of its route, such as the length of a name (it is never cut and never skipped; a verdict resolves it);
- a record already in the Tenant has the same name as a planned one and other details;
- a mapped record is not in the Tenant, archived ones included;
- the staging set was written for another target;
- the target is the demo Tenant;
- the session has no active Tenant, which the session route answers with 409;
- the role is not Admin or Dispatcher, or the Tenant is not confirmed;
- a work directory is left over from a broken run (ADR-0067).

A report line does not stop the import: a Client that enters without billing details, a pair that enters as two Locations, a row that stays out for lack of a verdict, a record that was adopted, and billing details or a Client note that were already there.

### What is already there

Every run reads the Tenant's Locations and Partners, archived ones included, and its Clients.

- A record that this import already created is skipped. For a Client, only the missing steps are finished, in the order create, billing details, Client note.
- A record that the import did not create but that is identical is adopted. A Location is identical when its normalised name and address are equal, a Client when its name and kind are, and a Partner when its name is.
- The same name with other details is a stop.
- Billing details and a Client note that already exist are never overwritten.

The script only creates. It never changes, archives, or overwrites a record.

### A record typed by hand during the import

A 409 protects only billing details and the Client note. A Location, a Client, or a Partner typed by hand between the check and the write would be doubled with no error. Three things cover this:

1. The import runs when the office enters no Location, Client, or Partner.
2. Right before it creates a Client, the script reads the Client list again and stops if a Client of the same normalised name has appeared. A Client gets this extra read because it cannot be archived.
3. After the last write the script reads the lists once more and reports every record that has the same normalised name as an imported one and that this run neither created nor adopted.

### The report

The report holds no name, address, phone, email, OIB, or note text. A line has its class, a fixed reason code, the record type, and the row id of the review list or the Transferpro id. A schema fault gives the field's name and the kind of fault, never the value. A failed request gives the status and the request id. The report goes to the screen and to a file. Only its totals go on the ticket.

### Audit

There is no new audit action and no mark in the data. The audit trace of the import is the ordinary entries of each create, with the operator as the actor. Part 1 of the staging set and the report are the record of what the import created (ADR-0067).

### Reading the export, and the lists

The script reads the export directly, through a library that only reads. It is a dev dependency with an exact version, it passes the repo's release-age, trust, and audit guards with no new exception, and neither `server/` nor `app/` imports it. The registry release of the most widely used spreadsheet library is ruled out, because its known vulnerabilities are fixed only in releases published outside the registry. The ticket checks that again.

If no reader passes the guards without a new exception, the three sheets are saved once by hand as CSV, and the preflight checks their headers and row counts. This fallback needs no new decision.

A review list is a CSV. From a returned list the script reads only the row id and the verdict columns. Every other column is for the reader. A list carries a fingerprint of the state it was made from.

### Rehearsal

The writes are rehearsed on preview, in a rehearsal Tenant, with an invented export (ADR-0067), the full number of requests, a forced stop, and a resume. Until the import itself, the real export reaches a server only in check mode.

### Production safety

1. No test Transfer is created in the pilot Tenant on production, by a script or by hand. The office practises on preview with invented bookings, which it types by hand. A real booking typed into production before the pilot starts is a real Transfer. An earlier starting point allowed a test duplicate of a real Client or Ride based on real data. It is rejected, because nothing on production can be taken back and real rows do not go to preview.
2. The demo seed touches only its own Tenant. It never touches the pilot Tenant, on any environment, and a pilot Tenant under test is never refreshed by the seed. The seed and `tenant:create` do not change.
3. The rehearsal Tenant is a Tenant of its own and never the demo Tenant. The next seed run would delete what a rehearsal wrote there.

### Price list

The import brings no price list, because the export has none. The raw price zones wait in part 1 of the staging set. From the pilot's start the office types the Price by hand. This record does not change ADR-0033.

## Consequences

The import does not give what #206 asks of an import that adds a migration: that a failed file leaves no partial rows. A run that stops midway leaves the records it had written. The check before the first write and the resume that finishes the rest stand in for that guarantee.

A refusal that the route schemas do not catch shows only during the import, as a stop that a resume finishes. For a Location and a Partner, a short gap for a hand-typed twin remains. The office archives the double.

Some Locations will be used once, and unjudged pairs enter as two. The office can archive them and cannot merge them. A Client that entered by a wrong verdict stays for good.

Host contacts, guest contacts, price zones, and the phone and email of a Client have no field in v1. They wait outside the database for the grills on Client and person records, on places of interest, and on the price list. ADR-0067 sets how long they may wait.

An Admin cannot tell an imported record from a hand-typed one in the audit log, except by its date and its actor. If the operator's account is removed, those entries show a former member.

A later import of another file can use this script only while part 2 of the staging set exists (ADR-0067). After that it is a new decision.
