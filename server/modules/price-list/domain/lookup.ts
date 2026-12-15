/**
 * The price-list lookup (ADR-0071). It is a pure function: the same facts
 * always give the same result. It does not read a Transfer, a Client, a
 * passenger count, a pickup time, or a stop.
 *
 * The five steps, in order:
 * 1. A start or an end with no price zone has no price. The reason says
 *    which end, or both when neither Location is in a zone.
 * 2. No chosen class has no price.
 * 3. An active row from the start zone to the end zone gives its amount.
 *    A row from a zone to itself is this step, so it is direct.
 * 4. Otherwise an active row in the opposite direction gives its amount,
 *    and the direction is reverse. One row can price both ways.
 * 5. Otherwise there is no price.
 *
 * An archived class was chosen, but its rows stop suggesting, so the
 * result is step 5 rather than "no class". A class id this Tenant does
 * not have is the same: a price was asked for and none exists, and that
 * is not an error. An archived row is skipped, so a direct archived row
 * falls through to the reverse row.
 */

export const PRICE_LOOKUP_REASONS = [
  'start_without_zone',
  'end_without_zone',
  'both_without_zone',
  'no_class',
  'no_row',
] as const

export type PriceLookupReason = (typeof PRICE_LOOKUP_REASONS)[number]

export type PriceDirection = 'direct' | 'reverse'

export interface PriceLookupRow {
  readonly fromZoneId: string
  readonly toZoneId: string
  readonly vehicleClassId: string
  readonly amount: string
  readonly currency: 'EUR'
  readonly archived: boolean
}

/** What the caller chose. `none` means the class was left empty. */
export type PriceLookupClass
  = | { readonly kind: 'none' }
    | { readonly kind: 'missing' }
    | { readonly kind: 'archived', readonly id: string }
    | { readonly kind: 'active', readonly id: string }

export interface PriceLookupFacts {
  readonly startZoneId: string | null
  readonly endZoneId: string | null
  readonly vehicleClass: PriceLookupClass
  readonly rows: readonly PriceLookupRow[]
}

export interface PriceLookupResult {
  readonly amount: string | null
  readonly currency: 'EUR' | null
  readonly direction: PriceDirection | null
  readonly reason: PriceLookupReason | null
  readonly startZoneId: string | null
  readonly endZoneId: string | null
}

function miss(facts: PriceLookupFacts, reason: PriceLookupReason): PriceLookupResult {
  return {
    amount: null,
    currency: null,
    direction: null,
    reason,
    startZoneId: facts.startZoneId,
    endZoneId: facts.endZoneId,
  }
}

function hit(
  facts: PriceLookupFacts,
  amount: string,
  direction: PriceDirection,
): PriceLookupResult {
  return {
    amount,
    currency: 'EUR',
    direction,
    reason: null,
    startZoneId: facts.startZoneId,
    endZoneId: facts.endZoneId,
  }
}

function activeRow(
  rows: readonly PriceLookupRow[],
  vehicleClassId: string,
  fromZoneId: string,
  toZoneId: string,
): PriceLookupRow | undefined {
  return rows.find(row =>
    !row.archived
    && row.currency === 'EUR'
    && row.vehicleClassId === vehicleClassId
    && row.fromZoneId === fromZoneId
    && row.toZoneId === toZoneId,
  )
}

export function resolvePrice(facts: PriceLookupFacts): PriceLookupResult {
  if (facts.startZoneId === null || facts.endZoneId === null) {
    if (facts.startZoneId === null && facts.endZoneId === null)
      return miss(facts, 'both_without_zone')
    return miss(facts, facts.startZoneId === null ? 'start_without_zone' : 'end_without_zone')
  }

  if (facts.vehicleClass.kind === 'none')
    return miss(facts, 'no_class')

  // An archived class, or an id this Tenant does not have, never suggests.
  if (facts.vehicleClass.kind !== 'active')
    return miss(facts, 'no_row')

  const direct = activeRow(facts.rows, facts.vehicleClass.id, facts.startZoneId, facts.endZoneId)
  if (direct)
    return hit(facts, direct.amount, 'direct')

  const reverse = activeRow(facts.rows, facts.vehicleClass.id, facts.endZoneId, facts.startZoneId)
  if (reverse)
    return hit(facts, reverse.amount, 'reverse')

  return miss(facts, 'no_row')
}
