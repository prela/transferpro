# The legacy export and the import's staging data outside the database

Status: proposed

This is a draft for the owner's review. The owner confirmed the decisions on 9 December 2026, in the grill of #611. It supersedes nothing. ADR-0012 stands. ADR-0066 decides what the import writes and how. Nothing from it is repeated here, and its words (export, review list, verdict, staging set, price zone, host) are used as it defines them.

## Context

The export of the pilot Tenant's legacy system holds personal data: the people who booked, guests, the hosts of accommodations, who are mostly private renters, and the contacts of business partners, some of whom are sole traders. ADR-0066 imports only part of it. The rest has no field in v1 and waits for later grills: host contacts and the phone and email of a Client for the grill on Client and person records, accommodations for the grill on places of interest, and price zones for the price-list grill.

The import also has to remember what it created. The office routes draw each record's id on the server, so the link between a row of the export and a record in Transferpro exists only where the script writes it down. The script reads the export in plain text, and a person reads the review lists in plain text.

The source keys are personal data too. The id of a row on the business-partner sheet carries an OIB, and the key of a Location is an accommodation's name and address. The script cannot tell a company from a sole trader or a private person. A plain hash of an OIB protects nothing, because the space of possible values is small enough to try in full.

The repo's one pattern for personal data kept outside the database is the backup (`docs/ops/backup-restore.md`): GnuPG symmetric encryption, a passphrase that is never committed and never an argument, files of mode `0600` outside the repo, a work directory that is removed on exit, and a fixed retention. Logs and audit entries hold field names and ids, never a name, an address, a phone, or an email (ADR-0012).

The alternatives were: delete everything within days of the import and ask the pilot Tenant for a fresh export later; keep everything with no deadline; a keyed fingerprint of the source key in the part that is kept for good; a readable source key there; never writing plain text to disk; a work directory that stays in plain text for the whole import period; a joint sitting so that no list travels; a shared cloud document or a plain mail attachment for the lists; and a rehearsal with the real export.

## Decision

### Two parts

The staging set has two separate parts.

**Part 1, provenance.** For each record the import created or adopted: its Transferpro id, the record type, the raw price zone of a Location, and the date of the import. It holds no personal data and no source key in any form. It is kept for good, and the import's report is kept beside it.

**Part 2, personal data.** It is tied to a record only through the Transferpro id of part 1. It holds:

- the map from each source key to its Transferpro id, with the target it was written for, which is the Tenant's id and the server's address;
- the host contacts of each Location, as person, role, and link to the accommodation;
- the raw phone, billing email, operational email, and payment term of each row of the business-partner sheet, including the rows that were not imported;
- the review lists and their verdicts;
- the export itself.

### One encrypted copy

Part 2 exists in one copy. It is encrypted as the backup is: GnuPG, a passphrase that is never in the repo and never an argument, and mode `0600`. The copy is on the owner's computer, outside the repo and outside any cloud drive. It is not on a computer that agents share.

The disk of that computer is encrypted, because deleting a file does not remove its content from the disk. The owner confirms this before the import, by reading the setting.

Every other copy that exists when this is accepted is reduced to that one. Each deletion happens only on the owner's explicit confirmation.

### Access

The owner and the owner's assistant have access, and nobody else. The assistant works on the owner's computer, and each command needs the owner's approval. The pilot Tenant may receive an encrypted review list, as set out below.

The content of part 2 is never written to a chat, an issue, a pull request, a log, the import's report, the repo, a test, or test data.

### While the script runs

Plain text exists only while a run lasts.

1. The script asks for the archive's passphrase through the terminal prompt. It is never an argument, an environment variable, or a file.
2. It decrypts the archive into a fresh work directory inside the checkout. The directory is ignored by git, its mode is `0700`, and the process runs with `umask 077`.
3. It reads the export and the lists there. It writes the map and the rest of part 2 there after every successful request.
4. At the end, on success, on an error, and on an interrupt, it encrypts a new archive, checks that the new archive decrypts, replaces the old one, and removes the work directory.
5. A work directory left over from a broken run stops the next run until the operator runs the closing step. The script does not delete it or reuse it silently, because it can be newer than the archive.

### Putting a file into the archive

The export, and later each returned review list, enters the archive through a command of the script. The command encrypts the named file into the archive and checks that the new archive decrypts and holds the file. It never deletes or changes the original. The operator deletes the plain original by hand, by the checklist, and the deletion is recorded.

### Review lists that travel

The script produces the review lists from the archive, on the owner's computer, with the same normalisation as the import. A list holds only what a verdict needs. It holds no host contact, no guest, no phone, and no email. The owner's assistant checks the lists on that computer.

The pilot Tenant reviews the lists. A list goes to the pilot Tenant as an encrypted file. The passphrase goes by another channel, and the list comes back the same way. The copies that travelled are deleted as soon as the verdicts are in the archive, and each deletion is recorded.

The data are the pilot Tenant's own, and the pilot Tenant sent them. Returning a list of its own business partners and accommodations is no new exposure.

### Deletion

Part 2 is deleted at the earliest of three moments:

- the module for Client and person records has taken the data over;
- the grill for that module has decided not to use them;
- 30 June 2027.

A later date needs a recorded decision of the owner. The same rule covers the export, the review lists, and every other copy. Each deletion is recorded with its date.

### The invented export

The rehearsal of ADR-0066 uses an invented export. The script generates it in a mode of its own, with no sign-in and no write to Transferpro, from the archive on the owner's computer.

1. The invented export takes over only the shape: the sheets, the columns, the number of rows, and the quirks of cells, such as a cell with several lines.
2. Repeats are part of the shape. One real value is replaced by the same invented value everywhere, so that the rehearsal exercises the merge rules.
3. Headers, columns with a fixed set of codes, and fixed values that are not personal and that the rules depend on, such as the spelling of the airport's name, are carried over as they are.
4. Numbers and dates are invented.
5. No real value of a free-text or identifying column crosses over: a name, an address, a person, a phone, an email, an OIB, a source id, or a note. The script compares its output with the source in those columns and stops on any match.

The rehearsal has a staging set of its own, bound to the rehearsal Tenant: an archive of the same kind, with its own passphrase. It holds the invented export and the rehearsal's map. Generating the invented export reads the real archive and changes nothing in it. A rehearsal run opens only the rehearsal's set, so the rehearsal never touches the real archive's set.

No real row of the export ever enters the repo, a test, or test data. The invented export is never committed either, because its shape comes from the real export. The real export reaches a server only in the check mode of ADR-0066 and in the import itself.

### For the legal review

Three points go to the legal review of the privacy documents (#206 step 35), with no conclusion here:

1. The owner holds the export and part 2 on the pilot Tenant's behalf, so the deadline and the protection have to match the processing agreement.
2. Host contacts reached the pilot Tenant one booking at a time. Keeping them for a later module is a reuse of that data.
3. A host's phone, which the office may write into a Transfer's note, leaves in the work-order email.

## Consequences

After part 2 is deleted, the script no longer knows which records it created. A later run recognises a record only when an identical one exists, by the rule of ADR-0066. A record that the office renamed in the meantime would enter again as new. A later import of another file is then a new decision.

The module for Client and person records has to take part 2 over before 30 June 2027. Otherwise the host contacts and the business partners' contacts are gone, and a later pass needs a fresh export from the pilot Tenant.

What lasts is part 1 and the report: the Transferpro ids of the imported records, by which an imported record can always be told from a hand-typed one, and the totals. The records and their names stay in the app. A row id of a review list means nothing once the archive is deleted.

A crash can leave plain text in the work directory until the next run. The encrypted disk and the stop on a leftover directory bound that.

Reviewing costs the pilot Tenant a tool that can open the encrypted file. The owner agrees on that tool with the pilot Tenant before the lists are sent.
