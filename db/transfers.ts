import { sql } from 'drizzle-orm'
import { boolean, check, foreignKey, index, integer, numeric, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { CHILD_SEAT_COUNT_MAX, CHILD_SEAT_COUNT_MIN, CLIENT_REFERENCE_MAX_LENGTH, FLIGHT_NUMBER_MAX_LENGTH, GROUP_PASSENGER_COUNT_MAX, GROUP_PASSENGER_COUNT_MIN, GUEST_NAME_MAX_LENGTH, LUGGAGE_COUNT_MAX, LUGGAGE_COUNT_MIN, NOTE_MAX_LENGTH, PASSENGER_COUNT_MAX, PASSENGER_COUNT_MIN, PAYMENT_METHODS, RIDE_STATES, TABLA_MAX_LENGTH } from '../shared'
import { clients } from './clients'
import { drivers } from './drivers'
import { locations } from './locations'
import { partners } from './partners'
import { vehicleClasses } from './price-list'
import { tenantTable } from './tenant-table'
import { vehicles } from './vehicles'

/**
 * One Transfer, many per Tenant.
 * `tenant_id` defaults to the session. The body never supplies it.
 * Start and end are Locations in this Tenant. The Client is too: the
 * composite foreign keys refuse another Tenant's id.
 * Price is EUR, numeric(10, 2), and may be zero. The airport mark is stored
 * as entered. There is no delete in this slice.
 * FORCE RLS and the grant are in the migration; drizzle-kit cannot emit them.
 */

const payments = sql.raw(PAYMENT_METHODS.map(method => `'${method}'`).join(', '))
const guestMax = sql.raw(String(GUEST_NAME_MAX_LENGTH))
const flightMax = sql.raw(String(FLIGHT_NUMBER_MAX_LENGTH))
const noteMax = sql.raw(String(NOTE_MAX_LENGTH))
const tablaMax = sql.raw(String(TABLA_MAX_LENGTH))
const referenceMax = sql.raw(String(CLIENT_REFERENCE_MAX_LENGTH))
const passengersMin = sql.raw(String(PASSENGER_COUNT_MIN))
const passengersMax = sql.raw(String(PASSENGER_COUNT_MAX))
const luggageMin = sql.raw(String(LUGGAGE_COUNT_MIN))
const luggageMax = sql.raw(String(LUGGAGE_COUNT_MAX))
const seatsMin = sql.raw(String(CHILD_SEAT_COUNT_MIN))
const seatsMax = sql.raw(String(CHILD_SEAT_COUNT_MAX))
const groupMin = sql.raw(String(GROUP_PASSENGER_COUNT_MIN))
const groupMax = sql.raw(String(GROUP_PASSENGER_COUNT_MAX))

export const transfers = tenantTable('transfers', {
  id: uuid('id').primaryKey().defaultRandom(),
  clientId: uuid('client_id').notNull(),
  pickupAt: timestamp('pickup_at', { withTimezone: true, mode: 'date' }).notNull(),
  startLocationId: uuid('start_location_id').notNull(),
  endLocationId: uuid('end_location_id').notNull(),
  passengerCount: integer('passenger_count').notNull(),
  guestName: text('guest_name').notNull(),
  flightNumber: text('flight_number'),
  // Empty until the aircraft has landed. The feed writes it only while it is empty.
  landingAt: timestamp('landing_at', { withTimezone: true, mode: 'date' }),
  // The live estimate. A change under 15 minutes is still stored (ADR-0028).
  expectedArrivalAt: timestamp('expected_arrival_at', { withTimezone: true, mode: 'date' }),
  // The last estimate the Driver was told, or the first stored one when none was.
  expectedArrivalBasisAt: timestamp('expected_arrival_basis_at', { withTimezone: true, mode: 'date' }),
  // This designator will not arrive at the pickup airport. Later asks do not call the status port.
  flightWillNotArrive: boolean('flight_will_not_arrive').notNull().default(false),
  // The will-not-arrive fact has been handed to the assigned Driver once.
  flightWillNotArriveHanded: boolean('flight_will_not_arrive_handed').notNull().default(false),
  price: numeric('price', { precision: 10, scale: 2 }).notNull(),
  payment: text('payment').notNull(),
  airportMark: boolean('airport_mark').notNull(),
  luggageCount: integer('luggage_count').notNull(),
  childSeatCount: integer('child_seat_count').notNull(),
  note: text('note'),
  // Empty text is a blank meet sign. It is not null, and it is not the guest name.
  tabla: text('tabla').notNull().default(''),
  // The Client's own booking number. Optional, not unique, and not an ExternalRef.
  clientReference: text('client_reference'),
  // Manual entry is the only channel in v1 (ADR-0035). The office never sends this.
  channel: text('channel').notNull().default('manual'),
  // The channel's own identity for this Transfer. Text, so a later channel can
  // store its own booking id. No default: the migration fills stored rows once,
  // then drops that default. An insert that omits it fails.
  externalId: text('external_id').notNull(),
  // One version covers this Transfer and its Ride (ADR-0046). A constant
  // default leaves existing rows at 0 without a table rewrite. The time and
  // the member stay null until an office data save.
  version: integer('version').notNull().default(0),
  dataChangedAt: timestamp('data_changed_at', { withTimezone: true, mode: 'date' }),
  // The member user id. Text, like audit actor ids. No foreign key: a member
  // who has left must not block the row, and the name is read from app.tenant_member.
  dataChangedBy: text('data_changed_by'),
  // The main Transfer's id. Null on a main Transfer and on every Transfer
  // that has never been linked. No default: existing rows stay unlinked
  // without a rewrite or an UPDATE (ADR-0054).
  link: uuid('link'),
  // How many passengers the Client booked for the whole group. Null on an
  // extra vehicle, and null until the first extra vehicle is added: empty
  // means this Transfer's own passenger count. No default, because a default
  // cannot read passenger_count and a copy would drift when that count changes.
  groupPassengerCount: integer('group_passenger_count'),
  // The class the Client ordered. Null until the office picks one. No
  // default and no backfill: existing rows stay empty without an UPDATE
  // or a table rewrite (ADR-0071).
  vehicleClassId: uuid('vehicle_class_id'),
}, table => [
  uniqueIndex('transfers_tenant_id_id').on(table.tenantId, table.id),
  // One ExternalRef per Tenant. The same external_id may exist in another Tenant.
  uniqueIndex('transfers_tenant_channel_external_id').on(table.tenantId, table.channel, table.externalId),
  // The day list reads one Tenant's pickups in instant order.
  index('transfers_tenant_pickup_at').on(table.tenantId, table.pickupAt),
  // The group read lists every extra vehicle of one main Transfer.
  index('transfers_tenant_link').on(table.tenantId, table.link),
  // Another Tenant's Transfer cannot be named. The pair is this Tenant's
  // own (tenant_id, id). Null link is not checked.
  foreignKey({
    name: 'transfers_link_fk',
    columns: [table.tenantId, table.link],
    foreignColumns: [table.tenantId, table.id],
  }),
  foreignKey({
    name: 'transfers_client_fk',
    columns: [table.tenantId, table.clientId],
    foreignColumns: [clients.tenantId, clients.id],
  }),
  foreignKey({
    name: 'transfers_start_location_fk',
    columns: [table.tenantId, table.startLocationId],
    foreignColumns: [locations.tenantId, locations.id],
  }),
  foreignKey({
    name: 'transfers_end_location_fk',
    columns: [table.tenantId, table.endLocationId],
    foreignColumns: [locations.tenantId, locations.id],
  }),
  // Another Tenant's class cannot be named. Null is not checked.
  foreignKey({
    name: 'transfers_vehicle_class_fk',
    columns: [table.tenantId, table.vehicleClassId],
    foreignColumns: [vehicleClasses.tenantId, vehicleClasses.id],
  }),
  check('transfers_passenger_count', sql`${table.passengerCount} between ${passengersMin} and ${passengersMax}`),
  check('transfers_guest_name', sql`${table.guestName} = btrim(${table.guestName}) and length(${table.guestName}) between 1 and ${guestMax}`),
  check('transfers_flight_number', sql`${table.flightNumber} is null or (${table.flightNumber} = btrim(${table.flightNumber}) and length(${table.flightNumber}) between 1 and ${flightMax})`),
  check('transfers_price', sql`${table.price} >= 0`),
  check('transfers_payment', sql`${table.payment} in (${payments})`),
  check('transfers_luggage_count', sql`${table.luggageCount} between ${luggageMin} and ${luggageMax}`),
  check('transfers_child_seat_count', sql`${table.childSeatCount} between ${seatsMin} and ${seatsMax}`),
  check('transfers_note', sql`${table.note} is null or (${table.note} = btrim(${table.note}) and length(${table.note}) between 1 and ${noteMax})`),
  check('transfers_tabla', sql`${table.tabla} = btrim(${table.tabla}) and length(${table.tabla}) <= ${tablaMax}`),
  check('transfers_client_reference', sql`${table.clientReference} is null or (${table.clientReference} = btrim(${table.clientReference}) and length(${table.clientReference}) between 1 and ${referenceMax})`),
  // The known channels. v1 has manual entry only.
  check('transfers_channel', sql`${table.channel} in ('manual')`),
  check('transfers_version', sql`${table.version} >= 0`),
  // A link never names its own row, and a linked Transfer's Price is 0.
  // One level, and the Price, are not a trigger (ADR-0054).
  check('transfers_link', sql`${table.link} is null or (${table.link} <> ${table.id} and ${table.price} = 0)`),
  // The group count is empty on an extra vehicle. When set, it is a group,
  // not one Vehicle's passenger count.
  check('transfers_group_passenger_count', sql`(${table.link} is null or ${table.groupPassengerCount} is null) and (${table.groupPassengerCount} is null or ${table.groupPassengerCount} between ${groupMin} and ${groupMax})`),
  // Version 0 has no recorded change. A later version names when and who.
  // `<> ''` is unknown when the member is null, and a CHECK accepts unknown,
  // so the member must also be present. Otherwise version >= 1 with no member passes.
  check('transfers_data_change', sql`(${table.version} = 0 and ${table.dataChangedAt} is null and ${table.dataChangedBy} is null) or (${table.version} >= 1 and ${table.dataChangedAt} is not null and ${table.dataChangedBy} is not null and ${table.dataChangedBy} <> '')`),
], { oneRowPerTenant: false })

/**
 * The execution of one Transfer. v1 has exactly one Ride, created with it,
 * in `unassigned`, with no Driver and no Vehicle. The row is never deleted.
 * `transfer_id` is unique, so a second Ride cannot be inserted.
 * The state check lists every ADR-0005 state. Assignment (#19) is the first
 * writer of `assigned`. That state has both a Driver and a Vehicle, and a
 * copy of the Driver's must-accept setting. `unassigned` has neither, and
 * the copy is null because there is no Driver yet.
 * `accepted` has the same pair, and the copy is true: a Ride that does not
 * require acceptance is never stored as `accepted`. The accept command
 * writes that state. This check only requires the pair.
 * There is no `assigned_at` or `assigned_by`. The audit entry records the
 * actor and the time (ADR-0014). `done`, `no-show`, and `cancelled` are
 * not constrained here.
 * `handed_off` has a Partner and neither a Driver nor a Vehicle. The
 * check is both ways, so closing or taking the Ride back must clear the
 * Partner, and a Partner cannot be stored on any other state. The column
 * is nullable and has no default: existing rows stay as they are, with
 * the Partner null, and this migration does not update them.
 * The copied flag is not part of that check. The handoff and take-back
 * commands clear it, because `unassigned` requires it null and a
 * handed-off Ride has no Driver whose setting to copy.
 * The composite foreign keys refuse another Tenant's Driver, Vehicle, or Partner.
 */

const states = sql.raw(RIDE_STATES.map(state => `'${state}'`).join(', '))

export const rides = tenantTable('rides', {
  id: uuid('id').primaryKey().defaultRandom(),
  transferId: uuid('transfer_id').notNull(),
  state: text('state').notNull(),
  driverId: uuid('driver_id'),
  vehicleId: uuid('vehicle_id'),
  // Null until assignment copies the Driver's setting. A later change to the Driver does not rewrite this.
  mustAccept: boolean('must_accept'),
  // Set only while `handed_off`. Nullable, no default, so existing rows are not rewritten.
  partnerId: uuid('partner_id'),
  // False until the office records that the Partner agreed. A constant
  // default, so adding the column rewrites no row (ADR-0062). True is
  // allowed only while the state is `handed_off`.
  partnerConfirmed: boolean('partner_confirmed').notNull().default(false),
}, table => [
  uniqueIndex('rides_transfer_id').on(table.transferId),
  // A decline alert references this Ride by (tenant_id, id). The id is already the key; this pair is what that foreign key needs.
  uniqueIndex('rides_tenant_id_id').on(table.tenantId, table.id),
  foreignKey({
    name: 'rides_transfer_fk',
    columns: [table.tenantId, table.transferId],
    foreignColumns: [transfers.tenantId, transfers.id],
  }),
  foreignKey({
    name: 'rides_driver_fk',
    columns: [table.tenantId, table.driverId],
    foreignColumns: [drivers.tenantId, drivers.id],
  }),
  foreignKey({
    name: 'rides_vehicle_fk',
    columns: [table.tenantId, table.vehicleId],
    foreignColumns: [vehicles.tenantId, vehicles.id],
  }),
  // A Partner from another Tenant cannot be stored. Null is allowed on every other state.
  foreignKey({
    name: 'rides_partner_fk',
    columns: [table.tenantId, table.partnerId],
    foreignColumns: [partners.tenantId, partners.id],
  }),
  check('rides_state', sql`${table.state} in (${states})`),
  check('rides_unassigned_open', sql`${table.state} <> 'unassigned' or (${table.driverId} is null and ${table.vehicleId} is null and ${table.mustAccept} is null)`),
  check('rides_assigned_pair', sql`${table.state} <> 'assigned' or (${table.driverId} is not null and ${table.vehicleId} is not null and ${table.mustAccept} is not null)`),
  check('rides_accepted_pair', sql`${table.state} <> 'accepted' or (${table.driverId} is not null and ${table.vehicleId} is not null and ${table.mustAccept} is true)`),
  // Both directions: handed off exactly when a Partner is set and the crew is clear (ADR-0048).
  check('rides_handed_off_partner', sql`(${table.state} = 'handed_off') = (${table.partnerId} is not null and ${table.driverId} is null and ${table.vehicleId} is null)`),
  // True only on a handoff that is still waiting, or that the Partner agreed (ADR-0062).
  check('rides_partner_confirmed_handed_off', sql`${table.partnerConfirmed} = false or ${table.state} = 'handed_off'`),
], { oneRowPerTenant: false })
