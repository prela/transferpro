import { z } from 'zod'

/**
 * A vehicle class name and a price zone name (ADR-0071). 200 matches the
 * other catalogues: long enough for a label, short enough that a pasted
 * paragraph is refused. A class name is unique among active classes
 * ignoring case. A zone name is unique per Tenant as written, so two
 * zones may differ only by case.
 */
export const PRICE_LIST_NAME_MAX_LENGTH = 200

export const PRICE_CURRENCY = 'EUR' as const

/**
 * numeric(10,2), above 0. The text is the two-place form so a float never
 * enters the row. 0 is refused: a free Transfer is typed by hand.
 */
export const PRICE_AMOUNT_PATTERN = /^(?:0|[1-9]\d{0,7})\.\d{2}$/

/** The only field a class or a zone audit row may name. The text stays off the row. */
export const PRICE_LIST_NAME_FIELDS = ['name'] as const

/**
 * A new price row records these field names, in this order, and never the
 * amount. The zone ids and the class id stay on the row, not in the entry.
 */
export const PRICE_ROW_CREATED_FIELDS = ['fromZoneId', 'toZoneId', 'vehicleClassId', 'amount', 'currency'] as const

/** A change records the amount field and not the new amount. */
export const PRICE_ROW_CHANGED_FIELDS = ['amount'] as const

export const priceListNameFieldsSchema = z.tuple([z.literal('name')])

export const priceRowCreatedFieldsSchema = z.tuple([
  z.literal('fromZoneId'),
  z.literal('toZoneId'),
  z.literal('vehicleClassId'),
  z.literal('amount'),
  z.literal('currency'),
])

export const priceRowChangedFieldsSchema = z.tuple([z.literal('amount')])

export const priceListNameSchema = z.string().trim().min(1).max(PRICE_LIST_NAME_MAX_LENGTH)

export const priceAmountSchema = z.string().regex(PRICE_AMOUNT_PATTERN).refine(value => value !== '0.00')

const archivedAtSchema = z.iso.datetime().nullable()

export const vehicleClassSchema = z.object({
  id: z.uuid(),
  name: priceListNameSchema,
  archivedAt: archivedAtSchema,
})

export type VehicleClass = z.infer<typeof vehicleClassSchema>

export const vehicleClassListSchema = z.object({
  vehicleClasses: z.array(vehicleClassSchema),
})

export type VehicleClassList = z.infer<typeof vehicleClassListSchema>

export const priceZoneSchema = z.object({
  id: z.uuid(),
  name: priceListNameSchema,
  locationIds: z.array(z.uuid()),
})

export type PriceZone = z.infer<typeof priceZoneSchema>

export const priceZoneListSchema = z.object({
  priceZones: z.array(priceZoneSchema),
})

export type PriceZoneList = z.infer<typeof priceZoneListSchema>

export const priceRowSchema = z.object({
  id: z.uuid(),
  fromZoneId: z.uuid(),
  toZoneId: z.uuid(),
  vehicleClassId: z.uuid(),
  amount: priceAmountSchema,
  currency: z.literal(PRICE_CURRENCY),
  archivedAt: archivedAtSchema,
})

export type PriceRow = z.infer<typeof priceRowSchema>

export const priceRowListSchema = z.object({
  priceRows: z.array(priceRowSchema),
})

export type PriceRowList = z.infer<typeof priceRowListSchema>

export const PRICE_LOOKUP_REASONS = [
  'start_without_zone',
  'end_without_zone',
  'both_without_zone',
  'no_class',
  'no_row',
] as const

export const priceLookupSchema = z.object({
  amount: priceAmountSchema.nullable(),
  currency: z.literal(PRICE_CURRENCY).nullable(),
  direction: z.enum(['direct', 'reverse']).nullable(),
  reason: z.enum(PRICE_LOOKUP_REASONS).nullable(),
  startZoneId: z.uuid().nullable(),
  endZoneId: z.uuid().nullable(),
}).refine(value =>
  (value.amount === null) === (value.reason !== null)
  && (value.amount === null) === (value.direction === null)
  && (value.amount === null) === (value.currency === null),
)

export type PriceLookup = z.infer<typeof priceLookupSchema>

/** The body was not a valid price-list write. Nothing is written. The text is not in the message. */
export class PriceListInputError extends Error {
  readonly statusCode = 400

  constructor() {
    super('Bad request')
    this.name = 'PriceListInputError'
  }
}

function nameFrom(raw: unknown): string {
  const parsed = z.strictObject({ name: z.string() }).safeParse(raw)
  if (!parsed.success)
    throw new PriceListInputError()
  const name = priceListNameSchema.safeParse(parsed.data.name)
  if (!name.success)
    throw new PriceListInputError()
  return name.data
}

export function parseCreateVehicleClass(raw: unknown): { name: string } {
  return { name: nameFrom(raw) }
}

export function parseRenameVehicleClass(raw: unknown): { name: string } {
  return { name: nameFrom(raw) }
}

export function parseCreatePriceZone(raw: unknown): { name: string } {
  return { name: nameFrom(raw) }
}

export function parseRenamePriceZone(raw: unknown): { name: string } {
  return { name: nameFrom(raw) }
}

function uuidField(raw: unknown, key: string): string {
  const parsed = z.strictObject({ [key]: z.uuid() }).safeParse(raw)
  if (!parsed.success)
    throw new PriceListInputError()
  const value = parsed.data[key]
  if (typeof value !== 'string')
    throw new PriceListInputError()
  return value
}

export function parseAddPriceZoneLocation(raw: unknown): { locationId: string } {
  return { locationId: uuidField(raw, 'locationId') }
}

export function parseMovePriceZoneLocation(raw: unknown): { zoneId: string } {
  return { zoneId: uuidField(raw, 'zoneId') }
}

export function parseCreatePriceRow(raw: unknown): {
  fromZoneId: string
  toZoneId: string
  vehicleClassId: string
  amount: string
} {
  const parsed = z.strictObject({
    fromZoneId: z.uuid(),
    toZoneId: z.uuid(),
    vehicleClassId: z.uuid(),
    amount: z.string(),
  }).safeParse(raw)
  if (!parsed.success)
    throw new PriceListInputError()
  const amount = priceAmountSchema.safeParse(parsed.data.amount.trim())
  if (!amount.success)
    throw new PriceListInputError()
  return { ...parsed.data, amount: amount.data }
}

export function parseChangePriceRowAmount(raw: unknown): { amount: string } {
  const parsed = z.strictObject({ amount: z.string() }).safeParse(raw)
  if (!parsed.success)
    throw new PriceListInputError()
  const amount = priceAmountSchema.safeParse(parsed.data.amount.trim())
  if (!amount.success)
    throw new PriceListInputError()
  return { amount: amount.data }
}

export interface PriceLookupQuery {
  readonly startLocationId: string
  readonly endLocationId: string
  readonly vehicleClassId: string | null
}

/**
 * GET /api/price-lookup. An absent class means none was chosen. A blank
 * class id is a bad query, not "no class", so it cannot hide a typo.
 */
export function parsePriceLookupQuery(raw: unknown): PriceLookupQuery {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw new PriceListInputError()
  const record = raw as Record<string, unknown>
  const allowed = new Set(['startLocationId', 'endLocationId', 'vehicleClassId'])
  if (Object.keys(record).some(key => !allowed.has(key)))
    throw new PriceListInputError()
  const start = z.uuid().safeParse(record.startLocationId)
  const end = z.uuid().safeParse(record.endLocationId)
  if (!start.success || !end.success)
    throw new PriceListInputError()
  if (record.vehicleClassId === undefined)
    return { startLocationId: start.data, endLocationId: end.data, vehicleClassId: null }
  const vehicleClassId = z.uuid().safeParse(record.vehicleClassId)
  if (!vehicleClassId.success)
    throw new PriceListInputError()
  return { startLocationId: start.data, endLocationId: end.data, vehicleClassId: vehicleClassId.data }
}
