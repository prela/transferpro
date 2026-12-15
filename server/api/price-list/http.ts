import { createError } from 'h3'
import { z } from 'zod'
import { PriceListInputError, QueryParamError } from '../../../shared'
import { PriceListConflictError, PriceListForbiddenError, PriceListNotFoundError } from '../../modules/price-list'
import { TenantAccessError } from '../../modules/tenancy'
import { rethrowTenantChanged } from '../tenant-changed'

/**
 * Turn a price-list failure into an HTTP error. The message stays a fixed
 * phrase for the status. A name or an amount is not copied from the thrown error.
 */
export function priceListHttpError(error: unknown): never {
  rethrowTenantChanged(error)
  if (error instanceof PriceListInputError || error instanceof QueryParamError || error instanceof PriceListNotFoundError || error instanceof PriceListForbiddenError || error instanceof TenantAccessError)
    throw createError({ statusCode: error.statusCode })
  if (error instanceof PriceListConflictError) {
    throw createError({
      statusCode: error.statusCode,
      data: { code: error.code },
    })
  }
  throw error
}

/** A route id. Anything but a uuid is 400 before the session is read. */
export function parsePriceListId(raw: unknown): string {
  const parsed = z.uuid().safeParse(raw)
  if (!parsed.success)
    throw createError({ statusCode: 400 })
  return parsed.data
}
