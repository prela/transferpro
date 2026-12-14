/**
 * Failures of the price list (ADR-0071). The message is a fixed phrase.
 * A class name, a zone name, or an amount is never copied onto it: the
 * HTTP layer sends the status, and a 409 also sends `code`.
 */

export class PriceListForbiddenError extends Error {
  readonly statusCode = 403

  constructor() {
    super('Forbidden')
    this.name = 'PriceListForbiddenError'
  }
}

export class PriceListNotFoundError extends Error {
  readonly statusCode = 404

  constructor() {
    super('Not Found')
    this.name = 'PriceListNotFoundError'
  }
}

export type PriceListConflictCode
  = | 'vehicle_class_name_taken'
    | 'price_zone_name_taken'
    | 'location_in_zone'
    | 'price_row_exists'
    | 'price_row_archived'

export class PriceListConflictError extends Error {
  readonly statusCode = 409
  readonly code: PriceListConflictCode

  constructor(code: PriceListConflictCode) {
    super('Conflict')
    this.name = 'PriceListConflictError'
    this.code = code
  }
}
