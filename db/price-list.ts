import { sql } from 'drizzle-orm'
import { check, foreignKey, index, numeric, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { PRICE_LIST_NAME_MAX_LENGTH } from '../shared'
import { locations } from './locations'
import { tenantTable } from './tenant-table'

/**
 * The price list (ADR-0071). Four tenant tables. Classes and rows are
 * archived, never deleted. Zones have no archive. Membership is the only
 * table with a DELETE grant: removing a Location from its zone deletes
 * the row. Foreign keys are composite with tenant_id, including membership
 * to locations, so a row cannot name another Tenant's Location.
 * A class name is unique among active classes, ignoring case. A zone name
 * is unique as written. One active price row per from-zone, to-zone, and
 * class. A row from a zone to itself is allowed. The amount is numeric(10,2)
 * and above 0. The currency is EUR.
 * FORCE RLS and the grants are in the migration; drizzle-kit cannot emit them.
 */

const nameMax = sql.raw(String(PRICE_LIST_NAME_MAX_LENGTH))

export const vehicleClasses = tenantTable('vehicle_classes', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),
}, table => [
  check('vehicle_classes_name', sql`${table.name} = btrim(${table.name}) and length(${table.name}) between 1 and ${nameMax}`),
  uniqueIndex('vehicle_classes_name_active').on(table.tenantId, sql`lower(${table.name})`).where(sql`${table.archivedAt} is null`),
  uniqueIndex('vehicle_classes_tenant_id_id').on(table.tenantId, table.id),
], { oneRowPerTenant: false })

export const priceZones = tenantTable('price_zones', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
}, table => [
  check('price_zones_name', sql`${table.name} = btrim(${table.name}) and length(${table.name}) between 1 and ${nameMax}`),
  uniqueIndex('price_zones_tenant_name').on(table.tenantId, table.name),
  uniqueIndex('price_zones_tenant_id_id').on(table.tenantId, table.id),
], { oneRowPerTenant: false })

export const priceZoneMembership = tenantTable('price_zone_membership', {
  id: uuid('id').primaryKey().defaultRandom(),
  zoneId: uuid('zone_id').notNull(),
  locationId: uuid('location_id').notNull(),
}, table => [
  uniqueIndex('price_zone_membership_location').on(table.tenantId, table.locationId),
  index('price_zone_membership_zone').on(table.tenantId, table.zoneId),
  foreignKey({
    name: 'price_zone_membership_zone_fk',
    columns: [table.tenantId, table.zoneId],
    foreignColumns: [priceZones.tenantId, priceZones.id],
  }),
  foreignKey({
    name: 'price_zone_membership_location_fk',
    columns: [table.tenantId, table.locationId],
    foreignColumns: [locations.tenantId, locations.id],
  }),
], { oneRowPerTenant: false })

export const priceRows = tenantTable('price_rows', {
  id: uuid('id').primaryKey().defaultRandom(),
  fromZoneId: uuid('from_zone_id').notNull(),
  toZoneId: uuid('to_zone_id').notNull(),
  vehicleClassId: uuid('vehicle_class_id').notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
  currency: text('currency').notNull().default('EUR'),
  archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),
}, table => [
  check('price_rows_amount', sql`${table.amount} > 0`),
  check('price_rows_currency', sql`${table.currency} = 'EUR'`),
  uniqueIndex('price_rows_active').on(table.tenantId, table.fromZoneId, table.toZoneId, table.vehicleClassId).where(sql`${table.archivedAt} is null`),
  uniqueIndex('price_rows_tenant_id_id').on(table.tenantId, table.id),
  foreignKey({
    name: 'price_rows_from_zone_fk',
    columns: [table.tenantId, table.fromZoneId],
    foreignColumns: [priceZones.tenantId, priceZones.id],
  }),
  foreignKey({
    name: 'price_rows_to_zone_fk',
    columns: [table.tenantId, table.toZoneId],
    foreignColumns: [priceZones.tenantId, priceZones.id],
  }),
  foreignKey({
    name: 'price_rows_class_fk',
    columns: [table.tenantId, table.vehicleClassId],
    foreignColumns: [vehicleClasses.tenantId, vehicleClasses.id],
  }),
], { oneRowPerTenant: false })
