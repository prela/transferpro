import { expect, it } from 'vitest'
import { PriceListConflictError, PriceListNotFoundError } from '../domain/errors'
import { priceListWriteError } from './write-error'

it('maps a duplicate class name to a conflict and does not keep the name', () => {
  const error = Object.assign(
    new Error('duplicate key value violates unique constraint "vehicle_classes_name_active" DETAIL: Key (name)=(Estate car)'),
    { code: '23505', constraint: 'vehicle_classes_name_active' },
  )
  const mapped = priceListWriteError(error)
  expect(mapped).toBeInstanceOf(PriceListConflictError)
  expect(mapped.message).toBe('Conflict')
  expect(mapped.message).not.toContain('Estate')
})

it('maps the other unique indexes and a foreign key, and hides any other failure', () => {
  expect(priceListWriteError({ code: '23505', constraint: 'price_zones_tenant_name', message: 'Town' }))
    .toMatchObject({ code: 'price_zone_name_taken' })
  expect(priceListWriteError({ code: '23505', message: 'price_zone_membership_location' }))
    .toMatchObject({ code: 'location_in_zone' })
  expect(priceListWriteError({ code: '23505', constraint: 'price_rows_active' }))
    .toMatchObject({ code: 'price_row_exists' })
  expect(priceListWriteError({ cause: { code: '23503', message: 'location' } })).toBeInstanceOf(PriceListNotFoundError)
  const other = priceListWriteError(Object.assign(new Error('amount 40.00'), { code: '23514' }))
  expect(other.message).toBe('Price list write failed')
  expect(other.message).not.toContain('40.00')
})
