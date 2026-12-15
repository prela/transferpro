import type { SQL } from 'drizzle-orm'
import type { PriceRow, PriceZone, VehicleClass } from '../../../../shared'
import type { TenantTransaction } from '../../../core/index'
import type { PriceListStore } from '../application/ports'
import type { PriceLookupRow } from '../domain/lookup'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { priceAmountSchema, priceRowSchema, priceZoneSchema, vehicleClassSchema } from '../../../../shared'
import { hideDatabaseError } from '../../../core/index'
import { priceListWriteError } from './write-error'

/**
 * Price-list SQL for one tenant session. The caller has already checked
 * the role. A missing id and another Tenant's id are both null, because
 * the select runs under row security. Writes map a unique violation or a
 * foreign key miss and never rethrow the Postgres message.
 */

const classColumns = sql`id, name, archived_at as "archivedAt"`
const zoneColumns = sql`id, name`
const rowColumns = sql`
  id,
  from_zone_id as "fromZoneId",
  to_zone_id as "toZoneId",
  vehicle_class_id as "vehicleClassId",
  amount::text as amount,
  currency,
  archived_at as "archivedAt"
`

const classRowSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  archivedAt: z.unknown().nullable(),
})

const zoneRowSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  locationIds: z.array(z.uuid()),
})

const rowSchema = z.object({
  id: z.uuid(),
  fromZoneId: z.uuid(),
  toZoneId: z.uuid(),
  vehicleClassId: z.uuid(),
  amount: z.string(),
  currency: z.string(),
  archivedAt: z.unknown().nullable(),
})

function toArchivedAt(value: unknown): string | null {
  if (value === null || value === undefined)
    return null
  if (value instanceof Date)
    return value.toISOString()
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (Number.isNaN(parsed.getTime()))
      throw new Error('Price list archived_at is not a timestamp.')
    return parsed.toISOString()
  }
  throw new Error('Price list archived_at is not a timestamp.')
}

function toClass(row: z.infer<typeof classRowSchema>): VehicleClass {
  return vehicleClassSchema.parse({ ...row, archivedAt: toArchivedAt(row.archivedAt) })
}

function toZone(row: z.infer<typeof zoneRowSchema>): PriceZone {
  return priceZoneSchema.parse(row)
}

function toRow(row: z.infer<typeof rowSchema>): PriceRow {
  const amount = priceAmountSchema.safeParse(row.amount)
  if (!amount.success || row.currency !== 'EUR')
    throw new Error('Price list amount is not a decimal.')
  return priceRowSchema.parse({
    ...row,
    amount: amount.data,
    currency: 'EUR',
    archivedAt: toArchivedAt(row.archivedAt),
  })
}

function one<T>(rows: T[], failure: string): T {
  const row = rows[0]
  if (!row)
    throw new Error(failure)
  return row
}

export function priceListStore(transaction: TenantTransaction): PriceListStore {
  async function read(query: SQL): Promise<unknown> {
    return hideDatabaseError(() => transaction.execute(query), 'Price list read failed')
  }

  async function write(query: SQL): Promise<unknown> {
    try {
      return await transaction.execute(query)
    }
    catch (error) {
      throw priceListWriteError(error)
    }
  }

  return {
    async listClasses(includeArchived) {
      const selected = z.object({ rows: z.array(classRowSchema) }).parse(await read(sql`
        select ${classColumns}
        from app.vehicle_classes
        where ${includeArchived ? sql`true` : sql`archived_at is null`}
        order by lower(name), name, id
      `))
      return selected.rows.map(toClass)
    },

    async findClass(id) {
      const selected = z.object({ rows: z.array(classRowSchema) }).parse(await read(sql`
        select ${classColumns}
        from app.vehicle_classes
        where id = ${id}
      `))
      const row = selected.rows[0]
      return row ? toClass(row) : null
    },

    async lockClass(id) {
      const selected = z.object({ rows: z.array(classRowSchema) }).parse(await read(sql`
        select ${classColumns}
        from app.vehicle_classes
        where id = ${id}
        for update
      `))
      const row = selected.rows[0]
      return row ? toClass(row) : null
    },

    async activeClassNameTaken(name, exceptId) {
      const selected = z.object({ rows: z.array(z.object({ id: z.uuid() })) }).parse(await read(sql`
        select id
        from app.vehicle_classes
        where archived_at is null
          and lower(name) = lower(${name})
          and id is distinct from ${exceptId}
        limit 1
      `))
      return selected.rows.length > 0
    },

    async insertClass(name) {
      const selected = z.object({ rows: z.array(classRowSchema) }).parse(await write(sql`
        insert into app.vehicle_classes (name)
        values (${name})
        returning ${classColumns}
      `))
      return toClass(one(selected.rows, 'Price list write failed'))
    },

    async updateClassName(id, name) {
      const selected = z.object({ rows: z.array(classRowSchema) }).parse(await write(sql`
        update app.vehicle_classes
        set name = ${name}
        where id = ${id}
        returning ${classColumns}
      `))
      return toClass(one(selected.rows, 'Price list write failed'))
    },

    async archiveClass(id, archivedAt) {
      const selected = z.object({ rows: z.array(classRowSchema) }).parse(await write(sql`
        update app.vehicle_classes
        set archived_at = ${archivedAt}
        where id = ${id}
        returning ${classColumns}
      `))
      return toClass(one(selected.rows, 'Price list write failed'))
    },

    async listZones() {
      const selected = z.object({ rows: z.array(zoneRowSchema) }).parse(await read(sql`
        select z.id, z.name,
               coalesce(array_agg(m.location_id order by m.location_id) filter (where m.location_id is not null), '{}'::uuid[]) as "locationIds"
        from app.price_zones as z
        left join app.price_zone_membership as m
          on m.tenant_id = z.tenant_id and m.zone_id = z.id
        group by z.tenant_id, z.id, z.name
        order by z.name, z.id
      `))
      return selected.rows.map(toZone)
    },

    async lockZone(id) {
      const selected = z.object({ rows: z.array(zoneRowSchema) }).parse(await read(sql`
        select ${zoneColumns},
               coalesce((
                 select array_agg(m.location_id order by m.location_id)
                 from app.price_zone_membership as m
                 where m.zone_id = app.price_zones.id
               ), '{}'::uuid[]) as "locationIds"
        from app.price_zones
        where id = ${id}
        for update
      `))
      const row = selected.rows[0]
      return row ? toZone(row) : null
    },

    async findZone(id) {
      const selected = z.object({ rows: z.array(zoneRowSchema) }).parse(await read(sql`
        select ${zoneColumns},
               coalesce((
                 select array_agg(m.location_id order by m.location_id)
                 from app.price_zone_membership as m
                 where m.zone_id = app.price_zones.id
               ), '{}'::uuid[]) as "locationIds"
        from app.price_zones
        where id = ${id}
      `))
      const row = selected.rows[0]
      return row ? toZone(row) : null
    },

    async zoneNameTaken(name, exceptId) {
      const selected = z.object({ rows: z.array(z.object({ id: z.uuid() })) }).parse(await read(sql`
        select id
        from app.price_zones
        where name = ${name}
          and id is distinct from ${exceptId}
        limit 1
      `))
      return selected.rows.length > 0
    },

    async insertZone(name) {
      const selected = z.object({ rows: z.array(z.object({ id: z.uuid(), name: z.string() })) }).parse(await write(sql`
        insert into app.price_zones (name)
        values (${name})
        returning id, name
      `))
      const row = one(selected.rows, 'Price list write failed')
      return toZone({ ...row, locationIds: [] })
    },

    async updateZoneName(id, name) {
      const selected = z.object({ rows: z.array(z.object({ id: z.uuid(), name: z.string() })) }).parse(await write(sql`
        update app.price_zones
        set name = ${name}
        where id = ${id}
        returning id, name
      `))
      const row = one(selected.rows, 'Price list write failed')
      const zone = await this.findZone(id)
      return zone ?? toZone({ ...row, locationIds: [] })
    },

    async lockMembership(locationId) {
      const selected = z.object({ rows: z.array(z.object({ zoneId: z.uuid() })) }).parse(await read(sql`
        select zone_id as "zoneId"
        from app.price_zone_membership
        where location_id = ${locationId}
        for update
      `))
      return selected.rows[0] ?? null
    },

    async insertMembership(zoneId, locationId) {
      await write(sql`
        insert into app.price_zone_membership (zone_id, location_id)
        values (${zoneId}, ${locationId})
      `)
    },

    async updateMembership(locationId, zoneId) {
      await write(sql`
        update app.price_zone_membership
        set zone_id = ${zoneId}
        where location_id = ${locationId}
      `)
    },

    async deleteMembership(locationId) {
      await write(sql`
        delete from app.price_zone_membership
        where location_id = ${locationId}
      `)
    },

    async listRows(includeArchived) {
      const selected = z.object({ rows: z.array(rowSchema) }).parse(await read(sql`
        select ${rowColumns}
        from app.price_rows
        where ${includeArchived ? sql`true` : sql`archived_at is null`}
        order by from_zone_id, to_zone_id, vehicle_class_id, id
      `))
      return selected.rows.map(toRow)
    },

    async lockRow(id) {
      const selected = z.object({ rows: z.array(rowSchema) }).parse(await read(sql`
        select ${rowColumns}
        from app.price_rows
        where id = ${id}
        for update
      `))
      const row = selected.rows[0]
      return row ? toRow(row) : null
    },

    async findActiveRow(fromZoneId, toZoneId, vehicleClassId) {
      const selected = z.object({ rows: z.array(rowSchema) }).parse(await read(sql`
        select ${rowColumns}
        from app.price_rows
        where archived_at is null
          and from_zone_id = ${fromZoneId}
          and to_zone_id = ${toZoneId}
          and vehicle_class_id = ${vehicleClassId}
        limit 1
      `))
      const row = selected.rows[0]
      return row ? toRow(row) : null
    },

    async insertRow(input) {
      const selected = z.object({ rows: z.array(rowSchema) }).parse(await write(sql`
        insert into app.price_rows (from_zone_id, to_zone_id, vehicle_class_id, amount, currency)
        values (${input.fromZoneId}, ${input.toZoneId}, ${input.vehicleClassId}, ${input.amount}, 'EUR')
        returning ${rowColumns}
      `))
      return toRow(one(selected.rows, 'Price list write failed'))
    },

    async updateRowAmount(id, amount) {
      const selected = z.object({ rows: z.array(rowSchema) }).parse(await write(sql`
        update app.price_rows
        set amount = ${amount}
        where id = ${id}
        returning ${rowColumns}
      `))
      return toRow(one(selected.rows, 'Price list write failed'))
    },

    async archiveRow(id, archivedAt) {
      const selected = z.object({ rows: z.array(rowSchema) }).parse(await write(sql`
        update app.price_rows
        set archived_at = ${archivedAt}
        where id = ${id}
        returning ${rowColumns}
      `))
      return toRow(one(selected.rows, 'Price list write failed'))
    },

    async zonesOfLocations(locationIds) {
      const unique = [...new Set(locationIds)]
      if (unique.length === 0)
        return new Map()
      const selected = z.object({
        rows: z.array(z.object({ locationId: z.uuid(), zoneId: z.uuid() })),
      }).parse(await read(sql`
        select location_id as "locationId", zone_id as "zoneId"
        from app.price_zone_membership
        where location_id in (${sql.join(unique.map(id => sql`${id}`), sql`, `)})
      `))
      return new Map(selected.rows.map(row => [row.locationId, row.zoneId]))
    },

    async rowsForClass(vehicleClassId) {
      const selected = z.object({
        rows: z.array(z.object({
          fromZoneId: z.uuid(),
          toZoneId: z.uuid(),
          vehicleClassId: z.uuid(),
          amount: z.string(),
          currency: z.literal('EUR'),
          archived: z.boolean(),
        })),
      }).parse(await read(sql`
        select from_zone_id as "fromZoneId",
               to_zone_id as "toZoneId",
               vehicle_class_id as "vehicleClassId",
               amount::text as amount,
               currency,
               archived_at is not null as archived
        from app.price_rows
        where vehicle_class_id = ${vehicleClassId}
      `))
      return selected.rows.map((row): PriceLookupRow => {
        const amount = priceAmountSchema.safeParse(row.amount)
        if (!amount.success)
          throw new Error('Price list amount is not a decimal.')
        return { ...row, amount: amount.data }
      })
    },
  }
}
