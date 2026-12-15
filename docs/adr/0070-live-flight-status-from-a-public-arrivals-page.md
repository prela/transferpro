# Live flight status from a public arrivals page in v1

Status: accepted

From the grill of #669, closed on 13 December 2026. The owner decided the starting point on 16 November 2026 and the business questions on 13 December 2026; the technical questions were answered on his behalf from those decisions. The owner accepted it on 13 December 2026. It partially supersedes ADR-0028, ADR-0033, and ADR-0039; the sentences are named under Superseded. ADR-0007, ADR-0010, ADR-0026, ADR-0032, ADR-0045, and ADR-0055 stand.

## Context

ADR-0028 wired the live-flight logic behind one flight-status port and named no supplier. The only adapter answers with an empty list, so on production a landing time is never written by itself and no expected arrival is stored. Free plans of flight-status APIs were checked and are too small and not for commercial use. A comment on #206 lists live flight among the additions for the pilot day, while the pilot acceptance of ADR-0033 does not ask for it.

## Decision

### Source

In v1 the flight status is read from the public arrivals page of a Croatian airport. A scraper per airport is conscious technical debt and comes with a written replacement plan. Flight-status APIs come later, through one de-duplicated list of the flights being tracked, asked per flight or per airport, whichever costs less.

Access rules for the source are an owner decision, recorded outside the repository. The scraper reads public pages only. It does not sign up, does not log in, and does not get around any protection.

### Pilot

The arrivals scraper for the pilot Tenant's airport is a pilot requirement. It lands before the code freeze on 23 December 2026, for the pilot on 7 January 2027. This settles the difference between #206 and ADR-0033 in favour of live flight for the pilot.

### Coverage

v1 covers only the pilot Tenant's airport. The adapter holds an explicit list of the IATA codes it covers, which in v1 is the one code from the env. A Ride whose start Location has a code outside that list is never asked, and it stays on the landing time a person records, the same as a Location with no code. A page of one airport cannot report an arrival at another, so an uncovered code asked of it could be stored as will not arrive here.

Tracking stays keyed by the IATA code on the Location, as ADR-0028 has it. Every Tenant whose airport Location carries a covered code is tracked. There is no new setting and no per-Tenant switch.

The uncovered code is filtered where a Ride is judged trackable, and nowhere else. The function that lists the due Tenants does not filter uncovered codes. A Tenant that has only uncovered codes still gets its job every 15 minutes, and that job sends no request outside.

### Names and configuration

No real airport, city, or page address is written in the repo. The env value `FLIGHT_STATUS` is `arrivals-page` or `none`, and the default is `none`. The adapter is named after the kind of source, not after an airport. The covered IATA code and the page address live only in the server env, as `FLIGHT_STATUS_AIRPORT` and `FLIGHT_STATUS_PAGE_URL`, and `arrivals-page` does not boot without both. Tests use an invented code and invented HTML.

### Driver notices

No mail is sent for a moved arrival or for will not arrive here before the code freeze. The work before 23 December is already the scraper and the screens, and a mail needs a change to the mail outbox, wording in both locales, and stale rules for two new kinds (ADR-0045). The Driver sees a moved arrival on the phone list, which refreshes every 60 seconds (ADR-0039). Will not arrive here is shown on the office and Driver screens. The two empty methods of the mail adapter stay empty, and the notification port is still called as ADR-0028 has it. Both mails, through the mail outbox, are a later issue.

### Will not arrive here on the screens

When a Ride's flight will not arrive here, the office row, the Ride detail, and the Driver card show "Let ne dolazi u ovu zračnu luku" / "Flight will not arrive here" where the flight time is shown. On the Driver card it replaces the expected-arrival line. A cancelled flight and a diverted flight share that one text, so no column and no migration are added. It goes away when the office changes the flight designator (#177).

The office also sees it as a Warning on the Ride, counted in "Upozorenja (n)". It is not Urgent. The Driver mail is deferred, so this Warning is the visible signal in the office. It shows on every Ride that is not finished and carries the fact: unassigned, assigned, accepted, and handed off. A done, no-show, or cancelled Ride does not show it.

The definition of a Warning stands: it does not block and asks for no action now. A cancellation is usually known hours before the pickup, because the flight is asked from 12 hours ahead, so the call to the guest is not an action for this minute.

### When the source fails

When an expected arrival is more than 30 minutes in the past and no landing time is stored, the office row, the Ride detail, and the Driver card show "nije potvrđeno" / "not confirmed" next to that time. This is derived when the page is read, as ADR-0032 has every warning, and adds no column. Otherwise the screens keep the last stored values, and a person can still record or clear the landing time.

No row for the flight changes nothing and tells nobody, as ADR-0028 says.

The adapter never throws. An HTTP error, a timeout, or a page that does not have the expected structure is returned as unreadable. A cycle with an unreadable page sends one event to the error tracker. The event holds no page address, no IATA code, and no flight number. The owner then decides whether to set `FLIGHT_STATUS=none`.

That event reaches someone only when `SENTRY_DSN` is set on production. Whether it is set has not been checked, and the owner checks it before the pilot.

### Expected arrival from the page

The owner decided this on 13 December 2026. The expected arrival of a row is its estimate when the page shows one, and its scheduled time otherwise. This holds for every status, cancelled and diverted included, so that every row carries an instant and can be matched to a pickup. A row with no instant would never be found, and a cancellation would never be stored. The Driver therefore sees an expected arrival from the first ask, and the first estimate that differs by at least 15 minutes from the timetable is a movement.

### Reading a row

The status of a row comes from a fixed list of words in the code, in Croatian and English. A word for landed with its own time is landed, a word for cancelled is cancelled, and a word for diverted is diverted. Any other word, known or not, with a time is expected. The words that change data in a harmful way are always explicit, and an unknown word only refreshes the estimate. An unknown word is logged at most once for each word in each cycle, so the list can grow from real pages. That word is the only page text on the line. A page on which no row has the expected structure is unreadable.

Every flight designator listed in a row is normalised the same way as the one on the Transfer, and a row answers a query when any of them is the designator asked. A designator that the page does not list gives nothing, as ADR-0028 has it for a flight with no row. An ICAO form is not translated. This matches what the page prints and is not the codeshare resolution that #171 left out.

A time on the page is a wall-clock time in `Europe/Zagreb` and is turned into an instant with the converter the repo already has, so summer time is handled. The date comes from the page: the address of the day, the heading of the day, or a date column. When the page gives none, the date is the one of yesterday, today, or tomorrow that puts the time nearest the instant of the fetch, and only when that is at most 12 hours away. Otherwise the row is skipped. A wrong day would put the arrival 24 hours from the pickup, outside the 6-hour match.

JSON is read through Zod alone, with no new dependency. HTML is read through one runtime library that only parses. It runs no script and is no browser DOM. It has an exact version, and it passes the trust policy, the release-age guard, and `pnpm audit` with no new exception and no entry in `allowBuilds`. If no library passes, the ticket stops and asks. Hand-written parsing was rejected because it breaks most easily when the page changes, which is this scraper's main risk.

### Landing time from the page

The scraper may write the landing time under every guard of ADR-0028. The landing time comes only from a row whose status says in so many words that the flight has landed and that carries its own landing time. Landed is never inferred from the time that has passed, from the estimate, or from the scheduled time. A row that says landed and has no time writes nothing. Fixture tests use invented HTML, one for each status.

Every landing time the source writes is on the one existing `landing-stored` log line, which gains the Transfer id, the landing time it wrote, and the instant of the cycle. The Tenant id comes from the log context, as ADR-0012 has it. The line holds no guest data, no flight number, no IATA code, and no page address. It adds no column and no migration. Carrying the landing time is a deliberate exception to the habit of keeping instants off log lines, made so that a No-show dispute can be traced to what the source wrote before anyone changed it.

How long the app logs are kept on production has not been checked. The owner checks it before the pilot, next to `SENTRY_DSN`.

### Cadence and requests

The ask stays every 15 minutes, near the landing and far from it, as ADR-0028 has it. This follows ADR-0028 and the owner's condition of 16 November that requests to the public page stay moderate. The owner may still change it.

The page is fetched at most once per cycle for the whole process, and every Tenant and every Ride of that cycle reads that one answer. It is fetched only when a trackable Ride needs an answer, so a cycle with nothing to ask sends no request. If the page puts each day on its own address, it is fetched at most once for each day that is asked, and never more than three times in a cycle.

This assumes that the app runs as one process on production. A second process would fetch the page a second time in each cycle.

A Ride is no longer asked once its pickup is more than 6 hours in the past. An arrival is matched only within 6 hours of the pickup, so after that no new arrival can match. The fetch is bounded from 12 hours before the pickup to 6 hours after it, inclusive: the due-Tenant list includes a pickup on either edge and leaves out one more than 6 hours past. The same edges are where a Ride is judged trackable. An unfinished Ride left open keeps its unclosed mark (ADR-0055).

### The port and where the page is fetched

The flight-status port names the IATA codes it covers, and a query names the airport it asks about. A Ride is trackable only when its start Location's code is covered. The adapter with no vendor covers no code, so `FLIGHT_STATUS=none` stops the tracking itself and not only the request. The adapter answers with a list of arrivals or with a shape that is not a list, which the ask already treats as unreadable. The adapter sends the error-tracker event, because only it knows that the one fetch of the cycle failed.

The page is fetched in the cycle itself, outside every database transaction and before the Tenant jobs are published, and only when at least one Tenant is due. The fetch has a hard timeout of 10 seconds. A Tenant job reads only the result kept in memory for its cycle instant. No database transaction waits on the network. If every job of a cycle waited on one shared fetch inside its own transaction, all of them would hold a transaction open for that time.

This refines the cycle rule above: the fetch is lazy for the cycle, not for each Ride. The fetch is bounded from 12 hours before the pickup to 6 hours after it, so a pickup more than 6 hours past does not keep the cycle fetching. The list of due Tenants still does not filter uncovered codes, so a cycle may still fetch when every listed Ride uses an uncovered code and then match nothing. That uncovered fetch stays within the 96 fetches a day.

When the page has an address for each day, the cycle fetches yesterday, today, and tomorrow in `Europe/Zagreb`, only the days the page offers, and never more than three. A Ride is asked from 12 hours before its pickup to 6 hours after it, so no other day can hold an arrival within 6 hours of the pickup.

Memory keeps the results of the last two cycles. A Tenant job that finds no result for its cycle instant, after a restart or a long delay, stores nothing, tells nobody, and writes one `status-missing` log line. It sends no error-tracker event, because a missing result is not a fault of the page. A test proves that a normal cycle followed by its Tenant job finds its result, so a wiring fault that left every job on `status-missing` cannot pass unnoticed.

### What the scraper may and may not do

The scraper may read the JSON address that the arrivals page itself calls, when it needs no key, token, session cookie, or login and gives every visitor the same answer. It may use a headless browser only when the page does not show the arrivals without one.

An active protection is never got around. A captcha, a challenge page, a 403, or a 429 is unreadable and sends the error-tracker event. There is no second try in that cycle, no captcha solving, no proxy, and no change of IP address.

### Limits on each request

After a 429, a 403, or a challenge page, the next four cycles send no request, which is one hour. A `Retry-After` header makes the pause longer, up to 2 hours at most, so a hostile header cannot blind the pilot for a day. The pause is kept in the memory of the process, and a restart forgets it. A paused cycle sends no new error-tracker event, and its Tenant jobs see unreadable.

A fixed User-Agent string is set in the code, not an env value. No error is tried again within the same cycle. At most three redirects are followed, and only to `https`. A response larger than 2 MB is unreadable. The timeout stays at 10 seconds.

### The kill switch

The source is switched off by setting `FLIGHT_STATUS=none` and restarting or deploying the app, because the env is read when the process starts. A short runbook in `docs/ops` says so, with no real names. Switching off deletes nothing. The screens keep the stored values and show "nije potvrđeno" once an expected arrival is more than 30 minutes past, and the office still records or clears the landing time by hand. Deleting what the source stored would be a destructive operation on production, which the Charter forbids an agent.

### If the page cannot be read

The owner's fallback, when the page blocks the scraper, is a paid flight-status API as a second adapter behind the same `FLIGHT_STATUS` switch. This record names no vendor.

The first step of the ticket is to look at the page. On 13 December 2026 the airport's web address redirected to another host, and that host did not answer within 15 seconds from one machine outside the server. The cause is not known: it may be blocking or a network fault. This is a risk for that first step. Later that night the owner fetched the airport's home page from the production server and from the build machine, and both answered 200, from the server in 0.23 seconds. Only the home page was checked, not the arrivals page or the data behind it. A block of the server is therefore unlikely for now. Whether the arrivals are in static HTML, in JSON, or drawn by JavaScript is still what the first step finds out. Reaching the page from production is the owner's check, because agents do not touch production.

The shared part is built before the code freeze whatever the first step finds: the port with its covered codes, the trackable filter, the fetch in the cycle, the screens, the Warning, "nije potvrđeno", the log line, and the tests. If the page shows the arrivals only through a headless browser, or if it blocks the server, no headless browser is built before the freeze. The paid API adapter, behind the same switch, is built before the freeze only if the owner has its key and a contract with its vendor by about 16 December 2026. Otherwise the pilot runs on the landing time a person records, which is how it works today, and the adapter comes after. Its key lives only in the server env.

### Replacement plan

The owner decided this on 13 December 2026. The scraper is replaced by an API adapter behind the same port and the same `FLIGHT_STATUS` switch when the first of these happens:

1. A Tenant needs an airport that the scraper does not cover. There is no second arrivals page: the next airport means the API, not another scraper.
2. The page is unreadable on more than 3 days in one calendar month.
3. The page blocks the server or shows the arrivals only through a headless browser, as above.
4. The review on 1 April 2027 at the latest.

The first replacement is an API asked per airport. It fits the cycle as it is: one fetch per airport and cycle, no Ride read, and no migration. An API asked per flight comes only if it is measurably cheaper, and then with its own decision. The cycle runs outside every Tenant session, so a de-duplicated list of flights across Tenants would need a new function that reads flight designators across Tenants, which is a migration and a privacy question.

The replacement keeps the port with its covered codes, the switch, the fetch in the cycle with its memory, the screens, the Warning, "nije potvrđeno", the log line, and the rules of ADR-0028. It removes the page adapter, its list of status words, its parser, and the parser's dependency.

### Preview

The owner decided this on 13 December 2026. Preview runs with `FLIGHT_STATUS=none`. Before the pilot, the owner may switch preview to `arrivals-page` for one trial of at most 3 days, with invented Rides that carry real flights of that day, and then switches it back to `none`. That trial is the only check of the real page before the pilot day that touches no production data. The demo seed is not tracked, because its airport has an invented code and its flight number is not a designator, and the fetch is lazy for the cycle, so the trial sends requests only while its Rides are due.

### Pilot acceptance

The owner decided this on 13 December 2026. The pilot acceptance list of ADR-0033 gains one item. The shared part is on production. If a working adapter, the page or the API, existed by the code freeze, `FLIGHT_STATUS` is on for it on production, and on the pilot day itself at least one Ride of that day has an expected arrival or a landing time from the source. If no working adapter existed by the freeze, because the page needs a headless browser or blocks the server and there was no API key in time, the pilot is accepted on the landing time a person records, and the source is the first piece of work after the pilot.

This assumes that the pilot day has at least one airport pickup with a tracked flight. In January the pilot Tenant may have a day with no flight at all. Such a day cannot prove the source, and a later day has to.

### Tests

Under `NODE_ENV=test` the app always gets a fake flight-status adapter, whatever `FLIGHT_STATUS` says, as the maps port does. CI and E2E never reach a real page. The adapter receives its `fetch` from outside, so its unit tests use invented HTML and JSON, one case for each rule above: each status, a landed row with and without a time, the estimate and the scheduled time, a codeshare row, a row with no date, a broken structure, a block with its pause and the 2-hour cap, the timeout, the redirects, the size limit, and the one error-tracker event with no address, code, or flight number. The ask is tested for the covered codes, the due-Tenant list from 12 hours before the pickup to 6 hours after it, the end at pickup plus 6 hours, a cycle followed by its job, `status-missing`, the two cycles in memory, and the fields of `landing-stored`. The env refuses `arrivals-page` without both values and never prints them. The office and Driver reads carry will not arrive here, and Tenant A cannot read it on Tenant B's Rides. The Warning shows on the four unfinished states and not on a finished Ride. "Nije potvrđeno" is off at exactly 30 minutes and on after that. E2E stores the facts in the database, as it does today, and checks the text, "Upozorenja (n)", and "nije potvrđeno" in both languages and both themes.

### Audit

As #171 has it, a write by the source has no audit entry. Switching the source on or off is an env change and has no audit entry, and the Warning is derived on read (ADR-0032). The trace of a disputed landing time is the `landing-stored` log line. There is no new audit action.

## Superseded

In ADR-0028:

1. "The feed vendor is a later ticket. This decision names no supplier." The source is the public arrivals page of the pilot Tenant's airport, with a paid API as the fallback and the replacement. This record still names no vendor.
2. "We ask the feed every 15 minutes from 12 hours before the pickup until a landing time is stored, the Ride is done, no-show, or cancelled, or the flight will not arrive at this airport." The ask also ends once the pickup is more than 6 hours in the past, and a Ride is asked only when its start Location's code is covered.
3. "When that code is missing, the Ride stays on the typed landing time and the feed writes nothing." An uncovered code is treated the same way.
4. In the consequences, "No vendor is chosen, so this decision does not add an adapter."

In ADR-0033, the list under Pilot acceptance gains the item under Pilot acceptance above. The rest of that list stands, the invoicing rule included.

In ADR-0039, the list of what is a Warning: "an overlap warning or a gap shorter than the relocation gap, a roster mismatch, and an expired-document warning". A flight that will not arrive here is also a Warning. The definition of the tier stands.

`CHARTER.md` lists a flight-tracking API as a v1 non-goal. It is not edited here, which follows ADR-0028, ADR-0031, and ADR-0033. A reader of that line reads it with this record.

## Consequences

The pilot depends on a page that nobody here controls. A change of its layout is noticed through the error tracker and the unreadable cycles, and the office then runs on the landing time it records, as it does today. A wrong landing time can still be written if the page itself is wrong, and the office clears it by hand.

The Driver hears about a moved arrival or a flight that will not arrive here only on the phone list, not by mail. When will not arrive here is handed to the notification port, the Ride remembers that it was handed even though the mail adapter sends nothing. When the mail ships later, a Ride that was already handed is not mailed again.

A second app process would double the requests to the page. A scaled deployment needs this record revisited.
