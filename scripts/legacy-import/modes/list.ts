import type { LegacyImportMode } from '../mode'
import type { ReviewListFile } from '../ports'
import { readAirportConfig } from '../airport-config'
import { BUSINESS_PARTNER_REVIEW_LIST } from '../business-partner-review-list'
import { resolveBusinessPartnerRules } from '../business-partner-rules'
import { resolveLocationRules } from '../location-rules'
import { LOCATION_REVIEW_LIST } from '../review-list'

/**
 * List mode (ADR-0066). No sign-in and no network: the transport port is
 * not used. Each review list is written into part 2. A stale or invalid
 * returned list is a stop and that file is left unchanged. The other
 * list is still written when its own verdicts are usable. Location lines
 * come first because the import writes Locations before Clients and Partners.
 */
export const runList: LegacyImportMode = async ({ args, ports }) => {
  // Before the archive's export. A bad file is a fixed sentence, and the
  // spelling never reaches a report line.
  const airports = readAirportConfig(args.airports)
  const read = await ports.exportSource.read()
  if (!read.ok)
    return { built: true, report: read.lines }

  const part2 = await ports.staging.readPart2()
  const exportBytes = part2.exportBytes ?? new Uint8Array()
  const locations = resolveLocationRules({
    bookings: read.export.bookings,
    exportBytes,
    returned: bytesOf(part2.reviewLists, LOCATION_REVIEW_LIST),
    airports,
  })
  const businessPartnerOutcome = resolveBusinessPartnerRules({
    bookings: read.export.bookings,
    businessPartners: read.export.businessPartners,
    exportBytes,
    returned: bytesOf(part2.reviewLists, BUSINESS_PARTNER_REVIEW_LIST),
  })
  if (locations.listBytes !== null || businessPartnerOutcome.listBytes !== null) {
    await ports.staging.writePart2({
      ...part2,
      reviewLists: putList(
        putList(part2.reviewLists, LOCATION_REVIEW_LIST, locations.listBytes),
        BUSINESS_PARTNER_REVIEW_LIST,
        businessPartnerOutcome.listBytes,
      ),
      locationPlan: locations.listBytes === null ? part2.locationPlan : locations.plan,
      clientPartnerPlan: businessPartnerOutcome.listBytes === null ? part2.clientPartnerPlan : businessPartnerOutcome.plan,
      businessPartnerContacts: businessPartnerOutcome.listBytes === null
        ? part2.businessPartnerContacts
        : businessPartnerOutcome.contacts,
    })
  }
  return { built: true, report: [...locations.lines, ...businessPartnerOutcome.lines] }
}

function bytesOf(lists: readonly ReviewListFile[], name: string): Uint8Array | null {
  return lists.find(file => file.name === name)?.bytes ?? null
}

/** Keep a stale file. Replace a list only when this run produced a new one. */
function putList(lists: readonly ReviewListFile[], name: string, bytes: Uint8Array | null): ReviewListFile[] {
  if (bytes === null)
    return [...lists]
  return [
    ...lists.filter(file => file.name !== name),
    { name, bytes },
  ]
}
