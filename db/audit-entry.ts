import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { check, index, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { auditActions, BILLING_DETAILS_FIELD_LISTS, CLIENT_KINDS, CONTACT_PERSON_ADDED_FIELD_LISTS, CONTACT_PERSON_CHANGED_FIELD_LISTS, DRIVER_FIELDS, INVOICING_SETTINGS_FIELD_LISTS, ISO_3166_1_ALPHA_2, LOCATION_FIELDS, OPERATIONAL_DAY_START_MAX, OPERATIONAL_DAY_START_MIN, PARTNER_CHANGED_FIELD_LISTS, PARTNER_CREATED_FIELD_LISTS, PRICE_LIST_NAME_FIELDS, PRICE_ROW_CHANGED_FIELDS, PRICE_ROW_CREATED_FIELDS, RIDE_ACCEPTED_FIELDS, RIDE_ASSIGNMENT_FIELDS, RIDE_HANDOFF_CLEAR_FIELDS, RIDE_HANDOFF_OPEN_FIELDS, RIDE_LANDING_FIELDS, RIDE_PARTNER_CHANGED_FIELDS, RIDE_PARTNER_CONFIRMATION_FIELDS, RIDE_TAKEN_BACK_FIELDS, RIDE_VEHICLE_CHANGE_FIELDS, tenantRoleSchema, TIME_ZONE_MAX_LENGTH, TRANSFER_CORRECTION_FIELDS, TRANSFER_FIELDS, VEHICLE_FIELDS, WAIT_MINUTES_MAX, WAIT_MINUTES_MIN } from '../shared'
import { appSchema, tenantTable } from './tenant-table'

export const auditAction = appSchema.enum('audit_action', auditActions)

// drizzle-kit writes a check's SQL into the migration as text, so literals are raw, never parameters.
const tenantRoles = sql.raw(tenantRoleSchema.options.map(role => `'${role}'`).join(', '))

/** `data` holds exactly `keys`, and each one is a Tenant role. */
function rolesOnly(data: AnyPgColumn, ...keys: string[]) {
  return sql.join([
    sql`${data} - ${sql.raw(`'{${keys.join(',')}}'::text[]`)} = '{}'::jsonb`,
    ...keys.map(key => sql`${data} ->> ${sql.raw(`'${key}'`)} in (${tenantRoles})`),
  ], sql` and `)
}

/** `data` holds exactly `from` and `to`. */
function fromToOnly(data: AnyPgColumn) {
  return sql`${data} - ${sql.raw(`'{from,to}'::text[]`)} = '{}'::jsonb`
}

/**
 * One side of a wait change: a JSON number whose text is an integer in range.
 * The CASE avoids casting a string, which would abort the check with a
 * different error than a shape violation.
 */
function minuteBound(data: AnyPgColumn, key: 'from' | 'to') {
  const name = sql.raw(`'${key}'`)
  const min = sql.raw(String(WAIT_MINUTES_MIN))
  const max = sql.raw(String(WAIT_MINUTES_MAX))
  return sql`(case when jsonb_typeof(${data} -> ${name}) = 'number' and (${data} ->> ${name}) ~ '^[0-9]+$' then (${data} ->> ${name})::integer between ${min} and ${max} else false end)`
}

function minutesFromTo(data: AnyPgColumn) {
  return sql.join([
    fromToOnly(data),
    minuteBound(data, 'from'),
    minuteBound(data, 'to'),
  ], sql` and `)
}

/**
 * One side of an operational-day start change: a JSON integer from 0 through 8.
 * The CASE avoids casting a string, which would abort the check with a
 * different error than a shape violation.
 */
function hourBound(data: AnyPgColumn, key: 'from' | 'to') {
  const name = sql.raw(`'${key}'`)
  const min = sql.raw(String(OPERATIONAL_DAY_START_MIN))
  const max = sql.raw(String(OPERATIONAL_DAY_START_MAX))
  return sql`(case when jsonb_typeof(${data} -> ${name}) = 'number' and (${data} ->> ${name}) ~ '^[0-9]+$' then (${data} ->> ${name})::integer between ${min} and ${max} else false end)`
}

function hoursFromTo(data: AnyPgColumn) {
  return sql.join([
    fromToOnly(data),
    hourBound(data, 'from'),
    hourBound(data, 'to'),
  ], sql` and `)
}

/** One side of a time-zone change: a string, length only. IANA is checked in Zod. */
function zoneBound(data: AnyPgColumn, key: 'from' | 'to') {
  const name = sql.raw(`'${key}'`)
  const max = sql.raw(String(TIME_ZONE_MAX_LENGTH))
  return sql`jsonb_typeof(${data} -> ${name}) = 'string' and length(${data} ->> ${name}) between 1 and ${max}`
}

function zonesFromTo(data: AnyPgColumn) {
  return sql.join([
    fromToOnly(data),
    zoneBound(data, 'from'),
    zoneBound(data, 'to'),
  ], sql` and `)
}

const clientKinds = sql.raw(CLIENT_KINDS.map(kind => `'${kind}'`).join(', '))

/** `data` holds exactly these keys, and nothing else. */
function keysOnly(data: AnyPgColumn, ...keys: string[]) {
  return sql`${data} - ${sql.raw(`'{${keys.join(',')}}'::text[]`)} = '{}'::jsonb`
}

/**
 * A platform mutation stores nothing but the action. An empty object keeps
 * a company name, and a person's name, off a row that is never deleted.
 */
function emptyData(data: AnyPgColumn) {
  return sql`${data} = ${sql.raw(`'{}'::jsonb`)}`
}

/**
 * A Client id stored as text. Zod's uuid is the same RFC 4122 shape.
 * `~*` so a lowercase or uppercase hex id both pass.
 */
function clientIdText(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'clientId'`)}) = 'string' and ${data} ->> ${sql.raw(`'clientId'`)} ~* ${sql.raw(`'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'`)}`
}

function kindText(data: AnyPgColumn, key: string) {
  const name = sql.raw(`'${key}'`)
  return sql`${data} ->> ${name} in (${clientKinds})`
}

const driverFields = sql.raw(DRIVER_FIELDS.map(field => `'${field}'`).join(', '))
const driverFieldsJson = sql.raw(`'${JSON.stringify([...DRIVER_FIELDS])}'::jsonb`)
const driverFieldCount = sql.raw(String(DRIVER_FIELDS.length))

/** A Driver id stored as text. Same RFC 4122 shape as a Client id. */
function driverIdText(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'driverId'`)}) = 'string' and ${data} ->> ${sql.raw(`'driverId'`)} ~* ${sql.raw(`'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'`)}`
}

/** `field` is one name from the Driver list. A phone number cannot sit here. */
function driverFieldText(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'field'`)}) = 'string' and ${data} ->> ${sql.raw(`'field'`)} in (${driverFields})`
}

/**
 * `fields` is a non-empty array of those names. Containment refuses a
 * string that is not a field name, so a phone or a date cannot be an element.
 */
function driverFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) between 1 and ${driverFieldCount} and ${data} -> ${sql.raw(`'fields'`)} <@ ${driverFieldsJson}`
}

const vehicleFields = sql.raw(VEHICLE_FIELDS.map(field => `'${field}'`).join(', '))
const vehicleFieldsJson = sql.raw(`'${JSON.stringify([...VEHICLE_FIELDS])}'::jsonb`)
const vehicleFieldCount = sql.raw(String(VEHICLE_FIELDS.length))

/** A Vehicle id stored as text. Same RFC 4122 shape as a Driver id. */
function vehicleIdText(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'vehicleId'`)}) = 'string' and ${data} ->> ${sql.raw(`'vehicleId'`)} ~* ${sql.raw(`'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'`)}`
}

/** `field` is one name from the Vehicle list. A plate cannot sit here. */
function vehicleFieldText(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'field'`)}) = 'string' and ${data} ->> ${sql.raw(`'field'`)} in (${vehicleFields})`
}

function vehicleFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) between 1 and ${vehicleFieldCount} and ${data} -> ${sql.raw(`'fields'`)} <@ ${vehicleFieldsJson}`
}

const locationFields = sql.raw(LOCATION_FIELDS.map(field => `'${field}'`).join(', '))
const locationFieldsJson = sql.raw(`'${JSON.stringify([...LOCATION_FIELDS])}'::jsonb`)
const locationFieldCount = sql.raw(String(LOCATION_FIELDS.length))

/** A Location id stored as text. Same RFC 4122 shape as a Vehicle id. A name cannot sit here. */
function locationIdText(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'locationId'`)}) = 'string' and ${data} ->> ${sql.raw(`'locationId'`)} ~* ${sql.raw(`'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'`)}`
}

/** `field` is one name from the Location list. An address cannot sit here. */
function locationFieldText(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'field'`)}) = 'string' and ${data} ->> ${sql.raw(`'field'`)} in (${locationFields})`
}

function locationFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) between 1 and ${locationFieldCount} and ${data} -> ${sql.raw(`'fields'`)} <@ ${locationFieldsJson}`
}

const transferFieldsJson = sql.raw(`'${JSON.stringify([...TRANSFER_FIELDS])}'::jsonb`)
const transferFieldCount = sql.raw(String(TRANSFER_FIELDS.length))

/**
 * `fields` names what was written on the Transfer. Containment refuses a
 * guest name, a flight number, a note, a tabla, a Client reference, or a price sitting in the array.
 */
function transferFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) between 1 and ${transferFieldCount} and ${data} -> ${sql.raw(`'fields'`)} <@ ${transferFieldsJson}`
}

/**
 * `transfer.created` always names the new Transfer. An extra vehicle also
 * names its main Transfer. Either shape is exact: a count cannot sit beside
 * the ids (ADR-0054).
 */
function transferCreatedKeys(data: AnyPgColumn) {
  const required = sql.raw(`'{transferId,rideId,clientId,startLocationId,endLocationId,fields}'::text[]`)
  const withMain = sql.raw(`'{transferId,rideId,clientId,startLocationId,endLocationId,fields,mainTransferId}'::text[]`)
  return sql`((${data} - ${required} = '{}'::jsonb) or (${data} - ${withMain} = '{}'::jsonb and ${uuidText(data, 'mainTransferId')}))`
}

const transferCorrectionFieldsJson = sql.raw(`'${JSON.stringify([...TRANSFER_CORRECTION_FIELDS])}'::jsonb`)
const transferCorrectionFieldCount = sql.raw(String(TRANSFER_CORRECTION_FIELDS.length))

/**
 * `fields` names what a correction changed. Containment refuses a guest
 * name, a flight number, a note, a tabla, a Client reference, or a price sitting in the array.
 */
function transferCorrectionFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) between 1 and ${transferCorrectionFieldCount} and ${data} -> ${sql.raw(`'fields'`)} <@ ${transferCorrectionFieldsJson}`
}

const rideAssignmentFieldsJson = sql.raw(`'${JSON.stringify([...RIDE_ASSIGNMENT_FIELDS])}'::jsonb`)
const rideAssignmentFieldCount = sql.raw(String(RIDE_ASSIGNMENT_FIELDS.length))

/**
 * `fields` names what assignment wrote. Containment refuses a plate, a phone,
 * or the must-accept value sitting in the array.
 */
function rideAssignmentFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) between 1 and ${rideAssignmentFieldCount} and ${data} -> ${sql.raw(`'fields'`)} <@ ${rideAssignmentFieldsJson}`
}

/** A clear and a reassignment name every assignment field, once each in length. */
function rideChangeFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) = ${rideAssignmentFieldCount} and ${data} -> ${sql.raw(`'fields'`)} <@ ${rideAssignmentFieldsJson}`
}

const rideVehicleChangeFieldsJson = sql.raw(`'${JSON.stringify([...RIDE_VEHICLE_CHANGE_FIELDS])}'::jsonb`)

/** A vehicle-only change names `vehicleId` and nothing else. */
function rideVehicleChangeFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) = 1 and ${data} -> ${sql.raw(`'fields'`)} <@ ${rideVehicleChangeFieldsJson}`
}

const rideLandingFieldsJson = sql.raw(`'${JSON.stringify([...RIDE_LANDING_FIELDS])}'::jsonb`)

/** A landing-time change names `landingAt` and nothing else. The instant is not a key. */
function rideLandingFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) = 1 and ${data} -> ${sql.raw(`'fields'`)} <@ ${rideLandingFieldsJson}`
}

const rideAcceptedFieldsJson = sql.raw(`'${JSON.stringify([...RIDE_ACCEPTED_FIELDS])}'::jsonb`)
const rideAcceptedFieldCount = sql.raw(String(RIDE_ACCEPTED_FIELDS.length))

/**
 * `fields` is exactly `state`. Containment refuses a plate, a phone, a guest
 * name, or the must-accept value sitting in the array.
 */
function rideAcceptedFieldsArray(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'fields'`)}) = 'array' and jsonb_array_length(${data} -> ${sql.raw(`'fields'`)}) between 1 and ${rideAcceptedFieldCount} and ${data} -> ${sql.raw(`'fields'`)} <@ ${rideAcceptedFieldsJson}`
}

/** An id stored as text. Same RFC 4122 shape as a Driver id. A plate cannot sit here. */
function uuidText(data: AnyPgColumn, key: string) {
  const name = sql.raw(`'${key}'`)
  return sql`jsonb_typeof(${data} -> ${name}) = 'string' and ${data} ->> ${name} ~* ${sql.raw(`'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'`)}`
}

/**
 * An id, or JSON null when the Ride had no Driver. A name cannot sit here.
 * The key is still required, so a missing Driver is stored as null rather than omitted.
 */
function nullableUuidText(data: AnyPgColumn, key: string) {
  const name = sql.raw(`'${key}'`)
  return sql`(jsonb_typeof(${data} -> ${name}) = 'null' or (jsonb_typeof(${data} -> ${name}) = 'string' and ${data} ->> ${name} ~* ${sql.raw(`'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'`)}))`
}

/**
 * A calendar date stored as text. Month and day are digits only.
 * Zod refuses 31 February; this check refuses a name or a plate in the same slot.
 */
function rosterDateText(data: AnyPgColumn) {
  return sql`jsonb_typeof(${data} -> ${sql.raw(`'rosterDate'`)}) = 'string' and ${data} ->> ${sql.raw(`'rosterDate'`)} ~ ${sql.raw(`'^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'`)}`
}

/**
 * An unavailability window names the window and exactly one of its Driver,
 * its Vehicle, and its Partner. Rows written before the Partner id existed
 * have no `partnerId` key and exactly one of the other two. No instant is a key.
 */
function unavailabilityIds(data: AnyPgColumn) {
  const driver = sql.raw(`'driverId'`)
  const vehicle = sql.raw(`'vehicleId'`)
  const partner = sql.raw(`'partnerId'`)
  const legacy = sql`${keysOnly(data, 'windowId', 'driverId', 'vehicleId', 'fields')} and ${uuidText(data, 'windowId')} and ${nullableUuidText(data, 'driverId')} and ${nullableUuidText(data, 'vehicleId')} and (jsonb_typeof(${data} -> ${driver}) = 'null') <> (jsonb_typeof(${data} -> ${vehicle}) = 'null')`
  const oneOfThree = sql`((jsonb_typeof(${data} -> ${driver}) = 'null')::int + (jsonb_typeof(${data} -> ${vehicle}) = 'null')::int + (jsonb_typeof(${data} -> ${partner}) = 'null')::int) = 2`
  const current = sql`${keysOnly(data, 'windowId', 'driverId', 'vehicleId', 'partnerId', 'fields')} and ${uuidText(data, 'windowId')} and ${nullableUuidText(data, 'driverId')} and ${nullableUuidText(data, 'vehicleId')} and ${nullableUuidText(data, 'partnerId')} and ${oneOfThree}`
  return sql`((${legacy}) or (${current}))`
}

const windowTimeFieldsJson = sql.raw(`'["startsAt","endsAt"]'::jsonb`)

/**
 * `fields` is one of the canonical arrays. Equality refuses a phone number,
 * a name, or a different order, so those cannot sit in a row that is never deleted.
 */
function contactPersonFields(data: AnyPgColumn, lists: readonly (readonly string[])[]) {
  const allowed = lists.map(list => `'${JSON.stringify(list)}'::jsonb`).join(', ')
  return sql`${keysOnly(data, 'clientId', 'contactPersonId', 'fields')} and ${uuidText(data, 'clientId')} and ${uuidText(data, 'contactPersonId')} and ${data} -> ${sql.raw(`'fields'`)} in (${sql.raw(allowed)})`
}

/**
 * A Client note records the Client id and the field name `note`.
 * Equality refuses the text, another field, or a different order.
 */
function clientNoteSaved(data: AnyPgColumn) {
  return sql`${keysOnly(data, 'clientId', 'fields')} and ${uuidText(data, 'clientId')} and ${data} -> 'fields' = '["note"]'::jsonb`
}

/**
 * Billing details record the Client id and the field names that changed.
 * Equality refuses a legal name, an OIB, a VAT id, an address, or a different order.
 */
function billingDetailsSaved(data: AnyPgColumn) {
  const allowed = BILLING_DETAILS_FIELD_LISTS.map(list => `'${JSON.stringify(list)}'::jsonb`).join(', ')
  return sql`${keysOnly(data, 'clientId', 'fields')} and ${uuidText(data, 'clientId')} and ${data} -> ${sql.raw(`'fields'`)} in (${sql.raw(allowed)})`
}

/**
 * An invoicing settings change records field names only. Equality refuses
 * a due-day count, a VAT rate, a line, or a token (ADR-0051).
 */
function invoicingSettingsChanged(data: AnyPgColumn) {
  const allowed = INVOICING_SETTINGS_FIELD_LISTS.map(list => `'${JSON.stringify(list)}'::jsonb`).join(', ')
  return sql`${keysOnly(data, 'fields')} and ${data} -> ${sql.raw(`'fields'`)} in (${sql.raw(allowed)})`
}

/**
 * An operating-area set or archive records the three field names, never the values.
 * Equality refuses a subset, a name, a coordinate, or a different order (ADR-0063).
 */
function operatingAreaFields(data: AnyPgColumn) {
  return sql`${keysOnly(data, 'fields')} and ${data} -> 'fields' = '["name","center","radiusM"]'::jsonb`
}

const isoCountries = sql.raw(ISO_3166_1_ALPHA_2.map(code => `'${code}'`).join(', '))

/** One side of a country change: JSON null, or an assigned alpha-2 code. */
function countrySide(data: AnyPgColumn, key: 'from' | 'to') {
  const name = sql.raw(`'${key}'`)
  return sql`(jsonb_typeof(${data} -> ${name}) = 'null' or ${data} ->> ${name} in (${isoCountries}))`
}

/**
 * A country change is from and to, and the two sides differ.
 * A code that is not assigned, or a name, cannot sit on the row.
 */
function countryFromTo(data: AnyPgColumn) {
  return sql.join([
    fromToOnly(data),
    countrySide(data, 'from'),
    countrySide(data, 'to'),
    sql`${data} -> 'from' is distinct from ${data} -> 'to'`,
  ], sql` and `)
}

/**
 * An invoice records its id and the Transfer reference. A number, an amount,
 * a link, or a guest cannot be a key (ADR-0051).
 */
function invoiceRecorded(data: AnyPgColumn) {
  return sql`${keysOnly(data, 'invoiceId', 'transferId')} and ${uuidText(data, 'invoiceId')} and ${uuidText(data, 'transferId')}`
}

/**
 * `fields` is one of the canonical Partner arrays. Equality refuses a name,
 * a phone, an email, a note, or a different order.
 */
function partnerFields(data: AnyPgColumn, lists: readonly (readonly string[])[]) {
  const allowed = lists.map(list => `'${JSON.stringify(list)}'::jsonb`).join(', ')
  return sql`${keysOnly(data, 'partnerId', 'fields')} and ${uuidText(data, 'partnerId')} and ${data} -> ${sql.raw(`'fields'`)} in (${sql.raw(allowed)})`
}

/** `fields` equals this canonical array. Order is part of the check, so a name cannot be rearranged in. */
function fieldsEqual(data: AnyPgColumn, fields: readonly string[]) {
  return sql`${data} -> ${sql.raw(`'fields'`)} = ${sql.raw(`'${JSON.stringify([...fields])}'::jsonb`)}`
}

/**
 * A handoff is the open shape when no Driver was cleared, or the clear
 * shape when the Driver and Vehicle ids were on the Ride. A name, a
 * plate, or a phone cannot sit in either (ADR-0048).
 */
function rideHandedOffShape(data: AnyPgColumn) {
  const open = sql`${keysOnly(data, 'rideId', 'partnerId', 'fields')} and ${uuidText(data, 'rideId')} and ${uuidText(data, 'partnerId')} and ${fieldsEqual(data, RIDE_HANDOFF_OPEN_FIELDS)}`
  const cleared = sql`${keysOnly(data, 'rideId', 'partnerId', 'driverId', 'vehicleId', 'fields')} and ${uuidText(data, 'rideId')} and ${uuidText(data, 'partnerId')} and ${uuidText(data, 'driverId')} and ${uuidText(data, 'vehicleId')} and ${fieldsEqual(data, RIDE_HANDOFF_CLEAR_FIELDS)}`
  return sql`((${open}) or (${cleared}))`
}

/** A change names the instants it moved: one of them, or both once each. */
function unavailabilityChangedFields(data: AnyPgColumn) {
  const fields = sql.raw(`'fields'`)
  return sql`jsonb_typeof(${data} -> ${fields}) = 'array' and ${data} -> ${fields} <@ ${windowTimeFieldsJson} and (jsonb_array_length(${data} -> ${fields}) = 1 or (jsonb_array_length(${data} -> ${fields}) = 2 and ${data} -> ${fields} @> ${windowTimeFieldsJson}))`
}

/**
 * Append-only (ADR-0014). The app role may only SELECT. Rows are written by
 * `audit.append_entry` and by the trigger on `auth.invitation`, and a trigger
 * refuses UPDATE, DELETE, and TRUNCATE for every role. drizzle-kit cannot
 * emit those grants, functions, or triggers; the migration SQL does.
 * User ids carry no foreign key, so an entry outlives the membership and the user.
 *
 * `audit_entry_shape` repeats `auditFactSchema` in the database, so no writer
 * can store a name or an email in a row that is never deleted. A new action
 * needs a branch here, or its rows are refused. Postgres checks constraints in
 * name order, so `audit_entry_data` refuses a non-object before the shape is read.
 */
export const auditEntry = tenantTable('audit_entry', {
  id: uuid('id').primaryKey().defaultRandom(),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  actorUserId: text('actor_user_id').notNull(),
  action: auditAction('action').notNull(),
  subjectUserId: text('subject_user_id'),
  data: jsonb('data').notNull(),
}, table => [
  index('audit_entry_tenant_occurred_at').on(table.tenantId, table.occurredAt.desc()),
  check('audit_entry_actor_user_id', sql`${table.actorUserId} <> ''`),
  check('audit_entry_data', sql`jsonb_typeof(${table.data}) = 'object'`),
  // `action::text` so this check does not cast the new labels to the enum.
  // drizzle applies every pending migration in one transaction, and Postgres
  // refuses to use an enum value added in that same transaction.
  check('audit_entry_shape', sql`(case ${table.action}::text
    when 'member.invited' then ${table.subjectUserId} is null and ${rolesOnly(table.data, 'role')}
    when 'member.role_changed' then ${table.subjectUserId} <> '' and ${rolesOnly(table.data, 'from', 'to')}
    when 'member.removed' then ${table.subjectUserId} <> '' and ${rolesOnly(table.data, 'role')}
    when 'member.invitation_revoked' then ${table.subjectUserId} is null and ${rolesOnly(table.data, 'role')}
    when 'settings.airport_wait_changed' then ${table.subjectUserId} is null and ${minutesFromTo(table.data)}
    when 'settings.elsewhere_wait_changed' then ${table.subjectUserId} is null and ${minutesFromTo(table.data)}
    when 'settings.time_zone_changed' then ${table.subjectUserId} is null and ${zonesFromTo(table.data)}
    when 'settings.operational_day_start_changed' then ${table.subjectUserId} is null and ${hoursFromTo(table.data)}
    when 'settings.transfer_duration_changed' then ${table.subjectUserId} is null and ${minutesFromTo(table.data)}
    when 'settings.relocation_gap_changed' then ${table.subjectUserId} is null and ${minutesFromTo(table.data)}
    when 'client.created' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'clientId', 'kind')} and ${clientIdText(table.data)} and ${kindText(table.data, 'kind')}
    when 'client.name_changed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'clientId')} and ${clientIdText(table.data)}
    when 'client.kind_changed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'clientId', 'from', 'to')} and ${clientIdText(table.data)} and ${kindText(table.data, 'from')} and ${kindText(table.data, 'to')}
    when 'driver.created' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'driverId', 'fields')} and ${driverIdText(table.data)} and ${driverFieldsArray(table.data)}
    when 'driver.field_changed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'driverId', 'field')} and ${driverIdText(table.data)} and ${driverFieldText(table.data)}
    when 'driver.archived' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'driverId')} and ${driverIdText(table.data)}
    when 'driver.unarchived' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'driverId')} and ${driverIdText(table.data)}
    when 'vehicle.created' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'vehicleId', 'fields')} and ${vehicleIdText(table.data)} and ${vehicleFieldsArray(table.data)}
    when 'vehicle.field_changed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'vehicleId', 'field')} and ${vehicleIdText(table.data)} and ${vehicleFieldText(table.data)}
    when 'vehicle.archived' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'vehicleId')} and ${vehicleIdText(table.data)}
    when 'location.created' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'locationId', 'fields')} and ${locationIdText(table.data)} and ${locationFieldsArray(table.data)}
    when 'location.field_changed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'locationId', 'field')} and ${locationIdText(table.data)} and ${locationFieldText(table.data)}
    when 'location.archived' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'locationId')} and ${locationIdText(table.data)}
    when 'transfer.created' then ${table.subjectUserId} is null and ${transferCreatedKeys(table.data)} and ${uuidText(table.data, 'transferId')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'clientId')} and ${uuidText(table.data, 'startLocationId')} and ${uuidText(table.data, 'endLocationId')} and ${transferFieldsArray(table.data)}
    when 'transfer.corrected' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'transferId', 'rideId', 'clientId', 'startLocationId', 'endLocationId', 'fields')} and ${uuidText(table.data, 'transferId')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'clientId')} and ${uuidText(table.data, 'startLocationId')} and ${uuidText(table.data, 'endLocationId')} and ${transferCorrectionFieldsArray(table.data)}
    when 'ride.assigned' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'vehicleId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${uuidText(table.data, 'vehicleId')} and ${rideAssignmentFieldsArray(table.data)}
    when 'ride.accepted' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${rideAcceptedFieldsArray(table.data)}
    when 'ride.accepted_by_phone' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${rideAcceptedFieldsArray(table.data)}
    when 'ride.returned_to_assigned' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${rideAcceptedFieldsArray(table.data)}
    when 'ride.done' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${rideAcceptedFieldsArray(table.data)}
    when 'ride.no_show' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${rideAcceptedFieldsArray(table.data)}
    when 'ride.no_show_early' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${rideAcceptedFieldsArray(table.data)}
    when 'ride.cancelled' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${nullableUuidText(table.data, 'driverId')} and ${rideAcceptedFieldsArray(table.data)}
    when 'ride.declined' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'vehicleId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${uuidText(table.data, 'vehicleId')} and ${rideChangeFieldsArray(table.data)}
    when 'ride.landing_recorded' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${nullableUuidText(table.data, 'driverId')} and ${rideLandingFieldsArray(table.data)}
    when 'ride.vehicle_changed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'vehicleId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${uuidText(table.data, 'vehicleId')} and ${rideVehicleChangeFieldsArray(table.data)}
    when 'ride.cleared' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'vehicleId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${uuidText(table.data, 'vehicleId')} and ${rideChangeFieldsArray(table.data)}
    when 'ride.reassigned' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'driverId', 'vehicleId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'driverId')} and ${uuidText(table.data, 'vehicleId')} and ${rideChangeFieldsArray(table.data)}
    when 'ride.handed_off' then ${table.subjectUserId} is null and ${rideHandedOffShape(table.data)}
    when 'ride.partner_changed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'partnerId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'partnerId')} and ${fieldsEqual(table.data, RIDE_PARTNER_CHANGED_FIELDS)}
    when 'ride.taken_back' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'partnerId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'partnerId')} and ${fieldsEqual(table.data, RIDE_TAKEN_BACK_FIELDS)}
    when 'ride.partner_confirmed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'partnerId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'partnerId')} and ${fieldsEqual(table.data, RIDE_PARTNER_CONFIRMATION_FIELDS)}
    when 'ride.partner_confirmation_cleared' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rideId', 'partnerId', 'fields')} and ${uuidText(table.data, 'rideId')} and ${uuidText(table.data, 'partnerId')} and ${fieldsEqual(table.data, RIDE_PARTNER_CONFIRMATION_FIELDS)}
    when 'roster.assigned' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rosterDate', 'driverId', 'vehicleId')} and ${rosterDateText(table.data)} and ${uuidText(table.data, 'driverId')} and ${uuidText(table.data, 'vehicleId')}
    when 'roster.changed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rosterDate', 'driverId', 'fromVehicleId', 'toVehicleId')} and ${rosterDateText(table.data)} and ${uuidText(table.data, 'driverId')} and ${uuidText(table.data, 'fromVehicleId')} and ${uuidText(table.data, 'toVehicleId')}
    when 'roster.cleared' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'rosterDate', 'driverId', 'vehicleId')} and ${rosterDateText(table.data)} and ${uuidText(table.data, 'driverId')} and ${uuidText(table.data, 'vehicleId')}
    when 'unavailability.added' then ${table.subjectUserId} is null and ${unavailabilityIds(table.data)} and ${table.data} -> 'fields' = ${windowTimeFieldsJson}
    when 'unavailability.changed' then ${table.subjectUserId} is null and ${unavailabilityIds(table.data)} and ${unavailabilityChangedFields(table.data)}
    when 'unavailability.removed' then ${table.subjectUserId} is null and ${unavailabilityIds(table.data)} and ${table.data} -> 'fields' = '["removed"]'::jsonb
    when 'contact_person.added' then ${table.subjectUserId} is null and ${contactPersonFields(table.data, CONTACT_PERSON_ADDED_FIELD_LISTS)}
    when 'contact_person.changed' then ${table.subjectUserId} is null and ${contactPersonFields(table.data, CONTACT_PERSON_CHANGED_FIELD_LISTS)}
    when 'contact_person.removed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'clientId', 'contactPersonId', 'fields')} and ${uuidText(table.data, 'clientId')} and ${uuidText(table.data, 'contactPersonId')} and ${table.data} -> 'fields' = '["removed"]'::jsonb
    when 'client_note.saved' then ${table.subjectUserId} is null and ${clientNoteSaved(table.data)}
    when 'billing_details.saved' then ${table.subjectUserId} is null and ${billingDetailsSaved(table.data)}
    when 'invoicing_settings.changed' then ${table.subjectUserId} is null and ${invoicingSettingsChanged(table.data)}
    when 'invoice.requested' then ${table.subjectUserId} is null and ${invoiceRecorded(table.data)}
    when 'invoice.issued' then ${table.subjectUserId} is null and ${invoiceRecorded(table.data)}
    when 'invoice.failed' then ${table.subjectUserId} is null and ${invoiceRecorded(table.data)}
    when 'invoice.cancelled' then ${table.subjectUserId} is null and ${invoiceRecorded(table.data)}
    when 'invoice.withdrawn' then ${table.subjectUserId} is null and ${invoiceRecorded(table.data)}
    when 'partner.created' then ${table.subjectUserId} is null and ${partnerFields(table.data, PARTNER_CREATED_FIELD_LISTS)}
    when 'partner.changed' then ${table.subjectUserId} is null and ${partnerFields(table.data, PARTNER_CHANGED_FIELD_LISTS)}
    when 'partner.archived' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'partnerId')} and ${uuidText(table.data, 'partnerId')}
    when 'partner.restored' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'partnerId')} and ${uuidText(table.data, 'partnerId')}
    when 'tenant.renamed' then ${table.subjectUserId} is null and ${emptyData(table.data)}
    when 'tenant.suspended' then ${table.subjectUserId} is null and ${emptyData(table.data)}
    when 'tenant.reactivated' then ${table.subjectUserId} is null and ${emptyData(table.data)}
    when 'settings.operating_area_set' then ${table.subjectUserId} is null and ${operatingAreaFields(table.data)}
    when 'settings.operating_area_archived' then ${table.subjectUserId} is null and ${operatingAreaFields(table.data)}
    when 'settings.country_changed' then ${table.subjectUserId} is null and ${countryFromTo(table.data)}
    when 'vehicle_class.created' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'vehicleClassId', 'fields')} and ${uuidText(table.data, 'vehicleClassId')} and ${fieldsEqual(table.data, PRICE_LIST_NAME_FIELDS)}
    when 'vehicle_class.renamed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'vehicleClassId', 'fields')} and ${uuidText(table.data, 'vehicleClassId')} and ${fieldsEqual(table.data, PRICE_LIST_NAME_FIELDS)}
    when 'vehicle_class.archived' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'vehicleClassId')} and ${uuidText(table.data, 'vehicleClassId')}
    when 'price_zone.created' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'priceZoneId', 'fields')} and ${uuidText(table.data, 'priceZoneId')} and ${fieldsEqual(table.data, PRICE_LIST_NAME_FIELDS)}
    when 'price_zone.renamed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'priceZoneId', 'fields')} and ${uuidText(table.data, 'priceZoneId')} and ${fieldsEqual(table.data, PRICE_LIST_NAME_FIELDS)}
    when 'price_zone.location_added' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'priceZoneId', 'locationId')} and ${uuidText(table.data, 'priceZoneId')} and ${uuidText(table.data, 'locationId')}
    when 'price_zone.location_removed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'priceZoneId', 'locationId')} and ${uuidText(table.data, 'priceZoneId')} and ${uuidText(table.data, 'locationId')}
    when 'price_row.created' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'priceRowId', 'fields')} and ${uuidText(table.data, 'priceRowId')} and ${fieldsEqual(table.data, PRICE_ROW_CREATED_FIELDS)}
    when 'price_row.changed' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'priceRowId', 'fields')} and ${uuidText(table.data, 'priceRowId')} and ${fieldsEqual(table.data, PRICE_ROW_CHANGED_FIELDS)}
    when 'price_row.archived' then ${table.subjectUserId} is null and ${keysOnly(table.data, 'priceRowId')} and ${uuidText(table.data, 'priceRowId')}
    else false end) is true`),
], { oneRowPerTenant: false })
