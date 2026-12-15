import { PriceListConflictError, PriceListNotFoundError } from '../domain/errors'

/**
 * Map a Postgres write failure to a price-list error. The original message
 * can contain a name or an amount, so it is never rethrown and never logged.
 * A duplicate active class, zone, membership, or row is a conflict. A
 * foreign key miss is not found: another Tenant's Location looks the same
 * as a missing one. Anything else is a fixed write failure.
 */
export function priceListWriteError(error: unknown): Error {
  const found = postgresFailure(error)
  if (found.code === '23505') {
    if (names(found, 'vehicle_classes_name_active'))
      return new PriceListConflictError('vehicle_class_name_taken')
    if (names(found, 'price_zones_tenant_name'))
      return new PriceListConflictError('price_zone_name_taken')
    if (names(found, 'price_zone_membership_location'))
      return new PriceListConflictError('location_in_zone')
    if (names(found, 'price_rows_active'))
      return new PriceListConflictError('price_row_exists')
  }
  if (found.code === '23503')
    return new PriceListNotFoundError()
  return new Error('Price list write failed')
}

function names(found: { constraint: string, message: string }, constraint: string): boolean {
  return found.constraint === constraint || found.message.includes(constraint)
}

function postgresFailure(error: unknown): { code?: string, constraint: string, message: string } {
  let current: unknown = error
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    const code = 'code' in current && typeof current.code === 'string' ? current.code : undefined
    const constraint = 'constraint' in current && typeof current.constraint === 'string' ? current.constraint : ''
    const message = 'message' in current && typeof current.message === 'string' ? current.message : ''
    if (code === '23505' || code === '23503')
      return { code, constraint, message }
    current = 'cause' in current ? current.cause : undefined
  }
  return { constraint: '', message: '' }
}
