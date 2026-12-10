import type { LegacyImportMode } from '../mode'
import { resolveLocationRules } from '../location-rules'
import { LOCATION_REVIEW_LIST } from '../review-list'

/**
 * List mode (ADR-0066). No sign-in and no network: the transport port is
 * not used. The review list is written into part 2. A stale or invalid
 * returned list is a stop and is left unchanged.
 */
export const runList: LegacyImportMode = async ({ ports }) => {
  const read = await ports.exportSource.read()
  if (!read.ok)
    return { built: true, report: read.lines }

  const part2 = await ports.staging.readPart2()
  const current = part2.reviewLists.find(file => file.name === LOCATION_REVIEW_LIST) ?? null
  const outcome = resolveLocationRules({
    bookings: read.export.bookings,
    exportBytes: part2.exportBytes ?? new Uint8Array(),
    returned: current?.bytes ?? null,
  })
  if (outcome.listBytes !== null) {
    await ports.staging.writePart2({
      ...part2,
      reviewLists: [
        ...part2.reviewLists.filter(file => file.name !== LOCATION_REVIEW_LIST),
        { name: LOCATION_REVIEW_LIST, bytes: outcome.listBytes },
      ],
      locationPlan: outcome.plan,
    })
  }
  return { built: true, report: outcome.lines }
}
