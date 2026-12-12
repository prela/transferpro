# Legacy import

One operator runs the one-time import of a Tenant's legacy catalogue. The decision records are [ADR-0066](../adr/0066-one-time-import-of-a-legacy-catalogue.md) and [ADR-0067](../adr/0067-legacy-export-and-staging-data-outside-the-database.md). This page uses their words. It names no person and no company, and it holds no value of the export.

The command is `pnpm legacy:import`, from a checkout of this repo. GnuPG is required. The `package.json` entry loads no env file, so the app's database URLs stay out of the process. The script adds no route, opens no database connection, and creates no Transfer, Ride, Driver, Vehicle, contact person, or price.

The password and the passphrase are prompts. They are never an argument, an environment variable, or a file. A flag named `--password`, `--admin-password`, or `--passphrase` is refused.

## Command

```sh
pnpm legacy:import <list|check|import|invent|add|close> \
  [--tenant <id>] [--server <url>] [--archive <path>] \
  [--rehearsal-archive <path>] [--file <path>] [--record <directory>] \
  [--airports <path>]
```

`<id>` is the target Tenant's id. `<url>` is HTTPS, or HTTP on localhost only, and it carries no user and no password. `<archive>`, `<rehearsal-archive>`, and `<record>` are outside the checkout. The archive is also outside any cloud drive.

Every finding is a stop or a report line. A stop exits 1. A run with no stop exits 0. The report is printed on the screen. With `--record`, the same lines are written to `legacy-import-report.json` in that directory, mode `0600`. Create that directory first, mode `0700`, outside the checkout: the report writer requires a directory that already exists, and it does not check the mode. Writing `part-1.json` creates a missing record directory. The screen and the file hold no name, address, phone, email, OIB, or note text. Only the totals go on issue #611.

Part 1 is `part-1.json` in the same directory. It holds, for each record the import created or adopted, the Transferpro id, the record type, the raw price zone of a Location, and the date of the import. It is kept for good. The report is kept beside it.

## Where the files live

Part 2 is one GnuPG archive, mode `0600`, on the owner's computer. The disk of that computer is encrypted. The owner confirms that, by reading the setting, before the import. The archive is not on a computer that agents share. Part 2 exists in one copy.

The rehearsal has a staging set of its own: an archive of the same kind, with its own passphrase, bound to the rehearsal Tenant. A rehearsal run opens only that archive.

Plain text of a run lives in `scripts/legacy-import/.work`, mode `0700`, and git ignores it. The script removes it at the end, on an error, and on an interrupt. A leftover directory stops the next run until `close`.

## Account

The operator's account is a Member of the target Tenant only, on preview and on production. On preview it is not also a Member of the demo Tenant. The role is Dispatcher. The operator uses that account's own email and password. A shared account is never used.

Check and import sign in, read the session, and print:

```text
Tenant: <the active Tenant's name>
Role: <the role>
Type yes to continue:
```

`yes` continues. Any other answer is a stop. A session with no active Tenant is a stop: the session route answers 409, which means the account is a Member of more than one Tenant on that server. The script neither chooses nor switches the active Tenant. The demo Tenant is a stop. The role has to be Admin or Dispatcher.

The script signs out at the end, on an error, and on an interrupt. The session cookie stays in process memory.

## What each command does

`add` encrypts one file into the archive and checks that the new archive decrypts and holds it.

```sh
pnpm legacy:import add --archive <archive> --file <path>
```

The passphrase is asked once when the archive already exists, and twice when this command creates it. The two answers have to match. The command prints `The plain original is still there.` The file is stored under its own base name. This command never deletes or changes the original.

`close` finishes a leftover work directory. It is the only command that may remove one.

```sh
pnpm legacy:import close --archive <archive>
```

Pass the archive the broken run opened. With no leftover, the command prints `There is no work directory to close.` and exits 0. A rejected passphrase, or an archive that cannot be read, leaves the leftover in place. A leftover whose plaintext was never finished is removed, and the archive is left as it is. A finished leftover is encrypted, checked, and only then replaces that archive.

`list` produces the review lists. It does not sign in and it sends no request.

```sh
pnpm legacy:import list --archive <archive> --record <record-directory> --airports <path>
```

It reads the export the archive holds and writes `locations.csv` and `business-partners.csv` into the archive. It reads verdicts from those same two files. A list that no longer matches the export and the rules it was made from is a stop, and that file is left unchanged. The rules include the airports file, so a list written before that file was set, or for a different file, is the same stop.

`invent` builds the invented export. It does not sign in and it sends no request.

```sh
pnpm legacy:import invent --archive <archive> --rehearsal-archive <rehearsal-archive> --record <record-directory> --airports <path>
```

The two paths are different archives, both outside the checkout. The command reads the real archive and changes nothing in it. It writes the invented export into the rehearsal archive. The rehearsal passphrase is asked once when that archive exists, and twice when this command creates it. A real value of a free-text or identifying column in the output is a stop, and the rehearsal archive is not written.

`check` signs in, reads, and builds the plan. It writes nothing.

```sh
pnpm legacy:import check --tenant <id> --server <url> --archive <archive> --record <record-directory>
```

`--tenant` and `--server` are required. The plan is the Locations, then the Partners, then the Clients. Partners are read with archived rows included. A Client in the plan is the create, then the billing details, then the Client note. The server the import runs against has `MAPS=none`.

`import` runs that check in the same process and writes only when the check has no stop.

```sh
pnpm legacy:import import --tenant <id> --server <url> --archive <archive> --record <record-directory>
```

The write order is Locations, then Partners, then Clients. A Location or a Partner is one request. A Client is the create, then the billing details, then the Client note. After each create the map in part 2 (each source key to its Transferpro id) and part 1 are written, before the next step. Right before each Client create the Client list is read again. A Client of the same normalised name that was not on that list at the check is a stop. A lost answer is looked up before another create. Any other error stops: the report, then sign-out, then the archive close. A second run skips what the first created. A Client's missing steps are the ones the card does not already hold: billing details and a Client note that already exist are not overwritten, and each gets a report line. A Client with no billing details gets a report line. The closing look runs only after a complete run. It reads Locations, Partners (archived included), and Clients, and reports a record of the same normalised name that this run neither created nor adopted.

ADR-0066 imports Locations and records from the business-partner sheet. `check` signs in and reads the Tenant's Locations, Partners (archived included), and Clients. `import` creates Locations, then Partners, then Clients, and only when the check has no stop. A Partner is one request. A Client is the create, then the billing details, then the Client note. `list` writes the business-partner review list and resolves its verdicts. A blank verdict on a row that has a booking is a Client of kind agency on that list, and `import` creates that Client.

ADR-0067: the export enters the archive through `add`, and the script reads it. As built, `add` stores the file under its base name. `list` and `invent` read the export held in part 2, and a missing export stops them with reason `export-shape`. `invent` is what writes that export, into the rehearsal archive. `check` and `import` read the Location plan and the Client and Partner plan `list` stored in part 2. They do not read the export. A plan with no airport code stops them with reason `airport-not-found`. The review lists stay in part 2 under `locations.csv` and `business-partners.csv`. `list` reads the verdicts from those files. There is no command that copies a file out of the archive, and `add` does not replace those two files. `list` and `invent` also read the airports file named by `--airports`. That file is not in the archive.

## Review lists

A review list is a CSV. The script reads the row id and the verdict columns. Every other column is for the reader. The fingerprint has to be the one the list was written with.

`locations.csv` verdict columns: `row_id`, `fingerprint`, `verdict`, `surviving_name`, `surviving_address`, `place_name`.

- A section `might-be-one-place` takes `merge`, with the surviving name.
- A section `needs-a-verdict` takes `one`, with the same surviving name on every row of the group and the same surviving address when one is written, or `different`, with `place_name` set and the surviving name and address empty.
- A section `number-only` is listed for information. A verdict on it is a stop. The pairs stay separate.
- A blank verdict merges nothing. A pair with no verdict stays two Locations. One accommodation name with several addresses and no verdict is disambiguated from the address. The review does not block the import.

`business-partners.csv` verdict columns: `row_id`, `fingerprint`, `verdict`, `client_kind`. The list holds no phone and no email.

- `client` or `both`, with `client_kind` set to `agency`, `hotel`, or `individual`.
- `partner`, with `client_kind` empty.
- `out`, with `client_kind` empty.
- A blank verdict: a row that has a booking in the export is resolved as a Client of kind agency. Every other row stays out. `import` creates the Client that resolution names, and a Partner when the verdict names one.

An invalid verdict stops the check with the row id and the reason.

## The airports file

`list` and `invent` read `--airports`. Check and import do not: they use the IATA code `list` stored on the Location plan. The file is JSON, outside the checkout, and it is not committed. It names the one airport the office entered, and every spelling of that airport in the export:

```json
{
  "iata": "<the three-letter code on that Location>",
  "spellings": ["<one spelling>", "<another spelling>"]
}
```

The code is the one on the airport Location. A spelling is a label the export uses for that airport, in the origin, the destination, the accommodation, or the address. The rules match a spelling after the same normalisation as a Location name, so case and punctuation do not need a second line. One airport, the one ADR-0066 looks up by its code. A second airport is a new decision.

## Before the import

1. The pilot Tenant exists on production. Its slug is not `demo`. It has a first Admin. The rehearsal Tenant is a Tenant of its own on preview, and it is not the demo Tenant.
2. The Admin invites the operator as Dispatcher. The operator's account is a Member of the target Tenant only, on preview and on production.
3. The office enters the airport by hand, with its IATA code. The script never creates a Location of kind `airport`. A missing airport stops the import.
4. Write the airports file, outside the checkout, from that code and the export's spellings of that airport. `invent` and `list` both take that same file. It is not committed.
5. The owner confirms which computer holds the archive, and confirms that its disk is encrypted, by reading the setting.
6. Agree the encryption tool with the pilot Tenant before a review list is sent. A list goes as an encrypted file. The passphrase goes by another channel, and the list comes back the same way.
7. Put the export file into the archive with `add`. The command prints `The plain original is still there.`
8. Delete every other copy of the export, the plain original included. Each deletion waits for the owner's confirmation, and each is recorded with its date.
9. The owner reads the production proxy's limits. Requests go one at a time. A retry runs only on 429, 502, 503, and 504, at most three times, and honours `Retry-After` up to 60 seconds. A longer wait is a stop.
10. Run `list` on the archive whose part 2 holds the export, with the airports file, and put the verdicts into `locations.csv` and `business-partners.csv`. `list` reads those files on the next run.
11. Tell the office to enter no Location, Client, or Partner while the import runs. The office's working instructions stay outside this repo.

## Rehearsal on preview

The writes are rehearsed on preview, in the rehearsal Tenant, with the invented export. No real row reaches a server before the check against production and the import itself. No test Transfer is created in the pilot Tenant on production. The office practises on preview with invented bookings, typed by hand. `invent` reads the export held in the real archive's part 2. After `add` alone that export is missing, and `invent` stops with `export-shape`.

1. `invent`, with the real archive, the rehearsal archive, and the airports file. It reads the export held in the real archive's part 2 and writes the invented export into the rehearsal archive. A spelling in the airports file is carried over when it is an origin or a destination. Every other place name is invented.
2. `list` on the rehearsal archive, with that same airports file. Then `check`, then `import`, with that same archive, the rehearsal Tenant's id, and the preview server. `list` takes no `--tenant` and no `--server`. `check` and `import` take no `--airports`. `import` needs `--record`.
3. Interrupt one `import` after it has created a Location, or after a Client's create and before its billing details. The script signs out and closes the archive. If `scripts/legacy-import/.work` remains, run `close` on the rehearsal archive, then run the same `import` again. The second run skips what the first created. A Client is not created again: only the billing details or the Client note that is still missing is written. Nothing is doubled.
4. Read the report. Keep the rehearsal's part 1 and report in the rehearsal's record directory. The rehearsal's archive is never the real archive.

## Check against production

Until the import itself, the real export reaches a server only in check mode.

```sh
pnpm legacy:import check --tenant <pilot-tenant-id> --server <production-url> --archive <real-archive> --record <record-directory>
```

Check writes nothing. It reads the Location plan and the Client and Partner plan in part 2. When the Location plan has no airport code, which is the plan before `list` has written one, the check stops with `airport-not-found`.

Confirm the printed Tenant name and role before typing `yes`.

## Import day

Run the import when the office enters no Location, Client, or Partner.

```sh
pnpm legacy:import import --tenant <pilot-tenant-id> --server <production-url> --archive <real-archive> --record <record-directory>
```

Type `yes` only when the printed Tenant is the pilot Tenant. A stop midway leaves the records already written. A Client stopped between its steps is finished by the next run: the create is not repeated, and only a missing billing-details save or Client note is written. Fix the cause, and when a work directory is left over run `close` on the real archive, then run the same `import` again.

`import` writes the Locations, Partners, and Clients in that same plan, and only when the check has no stop. The order is Locations, then Partners, then Clients.

## After the import

1. Read the report on the screen and in `legacy-import-report.json`. Read `part-1.json`.
2. Post only the report's totals on issue #611.
3. The pilot Tenant's Admin removes the operator's account when it existed only for the import.
4. Keep part 1 and the report. They hold no personal data.

## Deletion of part 2

Part 2 is deleted at the earliest of three moments:

- the module for Client and person records has taken the data over;
- the grill for that module has decided not to use them;
- 30 June 2027.

A later date needs a recorded decision of the owner. The same rule covers the export, the review lists, and every other copy.

These deletions happen only on the owner's explicit confirmation. Record each one with its date. The record names the kind of copy and the date. It holds no name, address, phone, email, OIB, or note text, and it is not committed to this repo.

- Every copy of the export other than the one archive, including the plain original `add` left in place.
- Every copy of a review list that travelled, as soon as the verdicts are in the archive.
- The airports file. It holds the export's spellings of the airport. It is not committed.
- Part 2 itself, by the deadline above.

Deleting a file does not remove its content from the disk. The encrypted disk is what covers that. After part 2 is deleted, the script no longer knows which records it created, and a later import of another file is a new decision.
