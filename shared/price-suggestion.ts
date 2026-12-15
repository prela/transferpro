import type { PriceLookup } from './price-list'

type PriceLookupReason = Exclude<PriceLookup['reason'], null>

/**
 * What the Transfer form shows beside the price (ADR-0071).
 * The lookup is asked for when the start, the end, or the class changes.
 * Nothing here is stored: no amount and no row id. The Price on the
 * Transfer changes only when the office applies the suggestion, or types
 * a price. An extra vehicle is Price 0, so it is offered nothing. A main
 * Transfer is offered the price of one vehicle. An invoiced Transfer can
 * still show the suggestion, and it cannot apply it.
 */

export type PriceSuggestionView
  = { readonly kind: 'hidden' }
    | { readonly kind: 'miss', readonly reason: PriceLookupReason }
    | {
      readonly kind: 'hit'
      readonly amount: string
      readonly currency: 'EUR'
      readonly startZoneName: string
      readonly endZoneName: string
      readonly className: string
      readonly direction: 'direct' | 'reverse'
      readonly canApply: boolean
    }

function catalogName(rows: readonly { readonly id: string, readonly name: string }[], id: string | null): string {
  if (id === null)
    return ''
  return rows.find(row => row.id === id)?.name ?? ''
}

export function priceSuggestionView(input: {
  readonly extraVehicle: boolean
  readonly priceLocked: boolean
  readonly lookup: PriceLookup | null
  readonly vehicleClassId: string | null
  readonly zones: readonly { readonly id: string, readonly name: string }[]
  readonly classes: readonly { readonly id: string, readonly name: string }[]
}): PriceSuggestionView {
  if (input.extraVehicle || input.lookup === null)
    return { kind: 'hidden' }
  if (input.lookup.reason !== null)
    return { kind: 'miss', reason: input.lookup.reason }
  // A hit and a miss are the only shapes the lookup returns. The amount
  // is the row for one vehicle, never a count times that row.
  const amount = input.lookup.amount
  const direction = input.lookup.direction
  if (amount === null || direction === null || input.lookup.currency === null)
    return { kind: 'hidden' }
  return {
    kind: 'hit',
    amount,
    currency: input.lookup.currency,
    startZoneName: catalogName(input.zones, input.lookup.startZoneId),
    endZoneName: catalogName(input.zones, input.lookup.endZoneId),
    className: catalogName(input.classes, input.vehicleClassId),
    direction,
    canApply: !input.priceLocked,
  }
}

/**
 * The price field after the apply action. A hidden suggestion, a miss,
 * and a locked price leave whatever the office already typed.
 */
export function priceAfterApply(
  current: string,
  view: PriceSuggestionView,
  format: (amount: string) => string,
): string {
  if (view.kind !== 'hit' || !view.canApply)
    return current
  return format(view.amount)
}
