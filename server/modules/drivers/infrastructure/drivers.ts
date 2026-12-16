import type { SQL } from 'drizzle-orm'
import type { CreateDriver, Driver, DriverField, DriverPatch, ExpiringDriverFacts } from '../../../../shared'
import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { DRIVER_FIELDS, driverDateSchema, driverEmailSchema, DriverInputError, driverKindSchema, driverSchema } from '../../../../shared'
import { hideDatabaseError } from '../../../core/index'
import { appendAuditEntry } from '../../audit'
import { adminOnly, officeOnly, requireRole } from '../../tenancy'

const driverRowSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: driverKindSchema,
  phone: z.string(),
  email: driverEmailSchema.nullable(),
  drivingLicenceExpiresOn: driverDateSchema,
  transportLicenceExpiresOn: driverDateSchema,
  memberUserId: z.string().nullable(),
  mustAccept: z.boolean(),
  archivedAt: z.unknown().nullable(),
})

const driverRows = z.object({
  rows: z.array(driverRowSchema),
})

const memberRows = z.object({
  rows: z.array(z.object({ role: z.string() })),
})

/** The Driver is not in this Tenant. Another Tenant's row looks the same. */
export class DriverNotFoundError extends Error {
  readonly statusCode = 404

  constructor() {
    super('Not Found')
    this.name = 'DriverNotFoundError'
  }
}

/** The Driver is archived and cannot be corrected. The name is not in the message. */
export class DriverArchivedError extends Error {
  readonly statusCode = 409
  readonly code = 'driver_archived'

  constructor() {
    super('Conflict')
    this.name = 'DriverArchivedError'
  }
}

const driverColumns = sql`
  id, name, kind, phone, email,
  driving_licence_expires_on::text as "drivingLicenceExpiresOn",
  transport_licence_expires_on::text as "transportLicenceExpiresOn",
  member_user_id as "memberUserId",
  must_accept as "mustAccept",
  archived_at as "archivedAt"
`

/**
 * Whether this Tenant has that Driver.
 * Another Tenant's id is absent: the select runs under the session's row security.
 * Assignment uses this when it does not need the lock. The roster uses `driverPresence`.
 */
export async function driverIsInTenant(transaction: TenantTransaction, actor: RoleActor, driverId: string): Promise<boolean> {
  // The caller that already holds the transaction is not the check (ADR-0050).
  officeOnly(actor)
  const selected = z.object({
    rows: z.array(z.object({ id: z.uuid() })),
  }).parse(await transaction.execute(sql`
    select id
    from app.drivers
    where id = ${driverId}
  `))
  return selected.rows.length === 1
}

/**
 * Whether this Tenant's Driver can be given a new roster day.
 * `archived` stays readable on a day already stored; a new day still refuses
 * it. A missing id and another Tenant's id are the same result.
 * The roster module calls this through the Drivers index, by id.
 * This read does not lock.
 */
export type DriverPresence = 'active' | 'archived' | 'missing'

export async function driverPresence(transaction: TenantTransaction, actor: RoleActor, driverId: string): Promise<DriverPresence> {
  // A roster day is office work. A Driver, and any other role, is refused first.
  officeOnly(actor)
  const selected = z.object({
    rows: z.array(z.object({
      archivedAt: z.unknown().nullable(),
    })),
  }).parse(await transaction.execute(sql`
    select archived_at as "archivedAt"
    from app.drivers
    where id = ${driverId}
  `))
  const row = selected.rows[0]
  if (!row)
    return 'missing'
  return toArchivedAt(row.archivedAt) === null ? 'active' : 'archived'
}

/**
 * Must-accept and archive for this Tenant's Driver, or null when the id is
 * absent, and a `for share` lock on that row.
 * Assignment copies `mustAccept` onto the Ride and refuses `archived`.
 * A correction of must-accept takes `for update`, and archive does too, so
 * neither can commit a different pair before the Ride update on this
 * transaction. The phone and the licence dates stay unread.
 * Another Tenant's id is null: the select runs under the session's row security.
 * `loadDrivers` does not lock. This read is only for the assign transaction.
 */
export interface DriverAssignState {
  readonly mustAccept: boolean
  readonly archived: boolean
}

export async function driverAssignState(
  transaction: TenantTransaction,
  actor: RoleActor,
  driverId: string,
): Promise<DriverAssignState | null> {
  // Assigning is office work. The phone never reads must-accept through this.
  officeOnly(actor)
  const selected = z.object({
    rows: z.array(z.object({
      mustAccept: z.boolean(),
      archivedAt: z.unknown().nullable(),
    })),
  }).parse(await readDriverForAssign(transaction, sql`
    select must_accept as "mustAccept", archived_at as "archivedAt"
    from app.drivers
    where id = ${driverId}
    for share
  `))
  const row = selected.rows[0]
  if (!row)
    return null
  return { mustAccept: row.mustAccept, archived: toArchivedAt(row.archivedAt) !== null }
}

/**
 * Active Driver ids of this Tenant. Capacity uses this for the fully
 * booked rule, so the name, the phone, and the email stay unread.
 * Archived rows are absent. Another Tenant's rows stay out under the
 * session's row security. An Admin or a Dispatcher may read them. Any other
 * role is refused before the query.
 */
export async function loadActiveDriverIds(transaction: TenantTransaction, actor: RoleActor): Promise<string[]> {
  officeOnly(actor)
  const selected = z.object({
    rows: z.array(z.object({ id: z.uuid() })),
  }).parse(await transaction.execute(sql`
    select id
    from app.drivers
    where archived_at is null
    order by id
  `))
  return selected.rows.map(row => row.id)
}

/**
 * This Tenant's Drivers, by name, so the office can find one.
 * Archived rows stay out of the default list. A caller that still needs the
 * name, such as an existing Ride or a decline alert, passes true.
 */
export async function loadDrivers(transaction: TenantTransaction, actor: RoleActor, includeArchived: boolean): Promise<Driver[]> {
  // The phone uses the narrower Driver readers. This list is the office shape.
  officeOnly(actor)
  const selected = driverRows.parse(await transaction.execute(sql`
    select ${driverColumns}
    from app.drivers
    where ${includeArchived ? sql`true` : sql`archived_at is null`}
    order by name, id
  `))
  return selected.rows.map(toDriver)
}

export interface DriverDocumentExpiry {
  readonly id: string
  readonly drivingLicenceExpiresOn: string
  readonly transportLicenceExpiresOn: string
}

/**
 * Expiry days for these Drivers. The phone, the email, and the name stay
 * unread. An empty id list reads nothing. Another Tenant's id is absent.
 * An admin or a dispatcher may read. Any other role is 403 before a query.
 * This read does not open a session, same as `loadDrivers`.
 */
export async function loadDriverDocumentExpiry(
  transaction: TenantTransaction,
  actor: RoleActor,
  driverIds: readonly string[],
): Promise<DriverDocumentExpiry[]> {
  // Licence dates are office data. A driver is refused on this read.
  // The caller passes the actor, not a bare role (ADR-0050).
  officeOnly(actor)
  const unique = [...new Set(driverIds)]
  if (unique.length === 0)
    return []
  if (unique.some(id => !z.uuid().safeParse(id).success))
    throw new DriverInputError()
  const selected = z.object({
    rows: z.array(z.object({
      id: z.uuid(),
      drivingLicenceExpiresOn: driverDateSchema,
      transportLicenceExpiresOn: driverDateSchema,
    })),
  }).parse(await transaction.execute(sql`
    select id,
      driving_licence_expires_on::text as "drivingLicenceExpiresOn",
      transport_licence_expires_on::text as "transportLicenceExpiresOn"
    from app.drivers
    where id in (${sql.join(unique.map(id => sql`${id}`), sql`, `)})
  `))
  return selected.rows
}

/**
 * The Driver linked to this member, or none.
 * The office list stays `loadDrivers`. The phone uses
 * `loadDriverIdForPhone` and `loadDriverLicencesForPhone`, which leave
 * the phone number and the email unread.
 */
export async function loadDriverLinkedToMember(transaction: TenantTransaction, actor: RoleActor, memberUserId: string): Promise<Driver[]> {
  // The row includes the phone and the email, so only the office may read it.
  officeOnly(actor)
  const selected = driverRows.parse(await transaction.execute(sql`
    select ${driverColumns}
    from app.drivers
    where member_user_id = ${memberUserId}
    order by name, id
  `))
  return selected.rows.map(toDriver)
}

const phoneDriverIdRows = z.object({
  rows: z.array(z.object({ id: z.uuid() })),
})

const phoneLicenceRows = z.object({
  rows: z.array(z.object({
    id: z.uuid(),
    name: driverSchema.shape.name,
    drivingLicenceExpiresOn: driverDateSchema,
    transportLicenceExpiresOn: driverDateSchema,
    memberUserId: driverSchema.shape.memberUserId,
    archivedAt: z.unknown().nullable(),
  })),
})

/**
 * The linked Driver's id, for the phone's Ride commands. An Admin, a
 * Dispatcher, and any other role are refused before the query. The name,
 * the phone, the email, and the licence dates stay unread. More than one
 * row is returned as-is: the caller treats that the same as none.
 */
export async function loadDriverIdForPhone(
  transaction: TenantTransaction,
  actor: RoleActor,
  memberUserId: string,
): Promise<{ readonly id: string }[]> {
  requireRole(actor, ['driver'])
  const selected = phoneDriverIdRows.parse(await transaction.execute(sql`
    select id
    from app.drivers
    where member_user_id = ${memberUserId}
    order by name, id
  `))
  return selected.rows
}

/**
 * The linked Driver's name and licence dates, for the phone's expiry list.
 * An Admin, a Dispatcher, and any other role are refused before the query.
 * The phone number and the email stay unread.
 */
export async function loadDriverLicencesForPhone(
  transaction: TenantTransaction,
  actor: RoleActor,
  memberUserId: string,
): Promise<ExpiringDriverFacts[]> {
  requireRole(actor, ['driver'])
  const selected = phoneLicenceRows.parse(await transaction.execute(sql`
    select id, name,
      driving_licence_expires_on::text as "drivingLicenceExpiresOn",
      transport_licence_expires_on::text as "transportLicenceExpiresOn",
      member_user_id as "memberUserId",
      archived_at as "archivedAt"
    from app.drivers
    where member_user_id = ${memberUserId}
    order by name, id
  `))
  return selected.rows.map(row => ({
    id: row.id,
    name: row.name,
    memberUserId: row.memberUserId,
    drivingLicenceExpiresOn: row.drivingLicenceExpiresOn,
    transportLicenceExpiresOn: row.transportLicenceExpiresOn,
    archivedAt: toArchivedAt(row.archivedAt),
  }))
}

/**
 * Insert one Driver and append `driver.created` on this transaction.
 * The entry names the fields that were set. It does not store the phone,
 * the email, the licence dates, or the kind. Must-accept stays off: the
 * column default writes false, and that default is not a field the caller set.
 * A linked Driver stores the sign-in email. The caller reads that address
 * with the auth role, the same pool that reads an invitation email.
 * The app role does not select auth.user.
 * The caller has already required a dispatcher or an admin.
 */
export async function addDriver(
  transaction: TenantTransaction,
  actor: RoleActor,
  actorUserId: string,
  input: CreateDriver,
  readSignInEmail: (userId: string) => Promise<string | null> = async () => null,
): Promise<Driver> {
  // The parser already refuses an address on a linked create. Repeat it here
  // so a caller that skips the parser cannot store a second address.
  if (input.memberUserId !== undefined && input.email !== undefined)
    throw new DriverInputError()
  const email = input.memberUserId === undefined
    ? input.email ?? null
    : await linkedSignInEmail(transaction, input.memberUserId, readSignInEmail)

  const selected = driverRows.parse(await writeDriver(transaction, sql`
    insert into app.drivers (
      name, kind, phone, email,
      driving_licence_expires_on, transport_licence_expires_on,
      member_user_id
    )
    values (
      ${input.name}, ${input.kind}, ${input.phone}, ${email},
      ${input.drivingLicenceExpiresOn}, ${input.transportLicenceExpiresOn},
      ${input.memberUserId ?? null}
    )
    returning ${driverColumns}
  `))
  const row = selected.rows[0]
  if (!row)
    throw new Error('Driver insert returned no row.')
  const driver = toDriver(row)
  await appendAuditEntry(transaction, actor, {
    action: 'driver.created',
    actorUserId,
    subjectUserId: null,
    data: { driverId: driver.id, fields: createdFields(input, email !== null) },
  })
  return driver
}

/**
 * Set archived_at. The Driver stays on the row so a Ride and a decline
 * alert can still show the name. A second archive writes nothing.
 * The caller has already required a dispatcher or an admin.
 */
export async function archiveStoredDriver(
  transaction: TenantTransaction,
  actor: RoleActor,
  actorUserId: string,
  driverId: string,
): Promise<Driver> {
  const current = await lockDriver(transaction, driverId)
  if (current.archivedAt !== null)
    return current

  const selected = driverRows.parse(await writeDriver(transaction, sql`
    update app.drivers
    set archived_at = now()
    where id = ${current.id}
    returning ${driverColumns}
  `))
  const row = selected.rows[0]
  if (!row)
    throw new Error('Driver archive returned no row.')
  const driver = toDriver(row)
  await appendAuditEntry(transaction, actor, {
    action: 'driver.archived',
    actorUserId,
    subjectUserId: null,
    data: { driverId: current.id },
  })
  return driver
}

/**
 * Clear archived_at. The Driver returns to the default list and can be
 * assigned again. A Driver who is already on that list writes nothing.
 * The caller has already required a dispatcher or an admin.
 */
export async function unarchiveStoredDriver(
  transaction: TenantTransaction,
  actor: RoleActor,
  actorUserId: string,
  driverId: string,
): Promise<Driver> {
  const current = await lockDriver(transaction, driverId)
  if (current.archivedAt === null)
    return current

  const selected = driverRows.parse(await writeDriver(transaction, sql`
    update app.drivers
    set archived_at = null
    where id = ${current.id}
    returning ${driverColumns}
  `))
  const row = selected.rows[0]
  if (!row)
    throw new Error('Driver unarchive returned no row.')
  const driver = toDriver(row)
  await appendAuditEntry(transaction, actor, {
    action: 'driver.unarchived',
    actorUserId,
    subjectUserId: null,
    data: { driverId: current.id },
  })
  return driver
}

/**
 * Correct the fields the patch names. One entry per field that changed,
 * and the entry stores the field name only. An email change names `email`
 * and does not store the address.
 * A patch that matches the locked row does not update and does not append.
 * An archived Driver is refused before any write.
 * A dispatcher who tries to change must-accept is refused before the update,
 * so the other fields in that patch are not written either.
 * An address on a Driver who has, or will have, an account is refused and
 * nothing is written. Linking copies the sign-in email over the stored one.
 * Unlinking leaves the address in place.
 * A missing row is not found, including a row that belongs to another Tenant.
 */
export async function correctDriver(
  transaction: TenantTransaction,
  actor: RoleActor,
  actorUserId: string,
  role: string,
  driverId: string,
  patch: DriverPatch,
  readSignInEmail: (userId: string) => Promise<string | null> = async () => null,
): Promise<Driver> {
  const current = await lockDriver(transaction, driverId)
  if (current.archivedAt !== null)
    throw new DriverArchivedError()
  let next = applyPatch(current, patch)
  // Only an Admin may change must-accept. A Dispatcher may correct the other fields.
  if (next.mustAccept !== current.mustAccept)
    adminOnly({ role })
  // The resulting row has an account, so the body may not choose the address.
  if (patch.email !== undefined && next.memberUserId !== null)
    throw new DriverInputError()
  if (next.memberUserId !== null && next.memberUserId !== current.memberUserId) {
    const email = await linkedSignInEmail(transaction, next.memberUserId, readSignInEmail)
    next = driverSchema.parse({ ...next, email })
  }

  const fields = changedFields(current, next)
  if (fields.length === 0)
    return current

  await writeDriver(transaction, sql`
    update app.drivers
    set name = ${next.name},
        kind = ${next.kind},
        phone = ${next.phone},
        email = ${next.email},
        driving_licence_expires_on = ${next.drivingLicenceExpiresOn},
        transport_licence_expires_on = ${next.transportLicenceExpiresOn},
        member_user_id = ${next.memberUserId},
        must_accept = ${next.mustAccept}
    where id = ${next.id}
  `)

  for (const field of fields) {
    await appendAuditEntry(transaction, actor, {
      action: 'driver.field_changed',
      actorUserId,
      subjectUserId: null,
      data: { driverId: current.id, field },
    })
  }
  return next
}

/**
 * Lock every Driver linked to this member, including an archived one.
 * The caller releases that Driver's Rides while the row stays locked,
 * then this clears the member link. Removal also clears the email in
 * the same update: a linked Driver must have an address, so the two
 * columns change together. A member with no Driver returns 0 and the
 * caller is not called. One entry per field that changed, the field
 * name only, in Driver field order. The caller has already required
 * an admin. The partial unique index is one Driver per member; a
 * second row, if one were ever present, is released the same way.
 * This read checks that allow-list itself (ADR-0050).
 */
export async function unlinkDepartingDriver(
  transaction: TenantTransaction,
  actor: RoleActor,
  actorUserId: string,
  memberUserId: string,
  clearEmail: boolean,
  releaseRides: (driverId: string) => Promise<number>,
): Promise<number> {
  adminOnly(actor)
  const selected = driverRows.parse(await hideDatabaseError(() => transaction.execute(sql`
    select ${driverColumns}
    from app.drivers
    where member_user_id = ${memberUserId}
    order by id
    for update
  `), 'Driver read failed'))

  let released = 0
  for (const row of selected.rows) {
    const driver = toDriver(row)
    released += await releaseRides(driver.id)
    const emailCleared = clearEmail && driver.email !== null
    const next = driverSchema.parse({
      ...driver,
      memberUserId: null,
      email: emailCleared ? null : driver.email,
    })
    const updated = z.object({
      rows: z.array(z.object({ id: z.uuid() })),
    }).parse(await writeDriver(transaction, sql`
      update app.drivers
      set member_user_id = null,
          email = ${next.email}
      where id = ${driver.id}
        and member_user_id is not null
      returning id
    `))
    if (!updated.rows[0])
      throw new Error('Driver write failed')

    for (const field of changedFields(driver, next)) {
      await appendAuditEntry(transaction, actor, {
        action: 'driver.field_changed',
        actorUserId,
        subjectUserId: null,
        data: { driverId: driver.id, field },
      })
    }
  }
  return released
}

/**
 * One address from the auth role. A missing account, or an address this
 * schema refuses, is a bad request. A thrown reader is replaced: its message
 * can carry the address.
 */
async function signInEmail(
  userId: string,
  readSignInEmail: (userId: string) => Promise<string | null>,
): Promise<string> {
  let email: string | null
  try {
    email = await readSignInEmail(userId)
  }
  catch {
    throw new Error('Driver read failed')
  }
  const parsed = driverEmailSchema.safeParse(email)
  if (!parsed.success)
    throw new DriverInputError()
  return parsed.data
}

/**
 * The member must be a driver of this Tenant. `app.tenant_member` is empty
 * for a user who belongs only to another Tenant, so the same check refuses
 * a cross-tenant link. The database trigger repeats it for a write that
 * skips this function.
 */
async function requireDriverMember(transaction: TenantTransaction, userId: string): Promise<void> {
  const selected = memberRows.parse(await transaction.execute(sql`
    select role
    from app.tenant_member
    where user_id = ${userId}
  `))
  const row = selected.rows[0]
  if (selected.rows.length !== 1 || row?.role !== 'driver')
    throw new DriverInputError()
}

function createdFields(input: CreateDriver, emailStored: boolean): DriverField[] {
  const fields: DriverField[] = ['name', 'kind', 'phone']
  // A blank address is the column default, the same way must-accept starts off.
  if (emailStored)
    fields.push('email')
  fields.push('drivingLicenceExpiresOn', 'transportLicenceExpiresOn')
  if (input.memberUserId !== undefined)
    fields.push('memberUserId')
  return fields
}

/**
 * The member must be a driver of this Tenant, and the address is that
 * member's sign-in email. The member check uses `app.tenant_member`.
 * The address comes from the auth role, not from a view the app role can select.
 */
async function linkedSignInEmail(
  transaction: TenantTransaction,
  userId: string,
  readSignInEmail: (userId: string) => Promise<string | null>,
): Promise<string> {
  await requireDriverMember(transaction, userId)
  return signInEmail(userId, readSignInEmail)
}

function changedFields(current: Driver, next: Driver): DriverField[] {
  return DRIVER_FIELDS.filter(field => next[field] !== current[field])
}

function applyPatch(current: Driver, patch: DriverPatch): Driver {
  return driverSchema.parse({
    id: current.id,
    name: patch.name === undefined ? current.name : patch.name,
    kind: patch.kind === undefined ? current.kind : patch.kind,
    phone: patch.phone === undefined ? current.phone : patch.phone,
    email: patch.email === undefined ? current.email : patch.email,
    drivingLicenceExpiresOn: patch.drivingLicenceExpiresOn === undefined
      ? current.drivingLicenceExpiresOn
      : patch.drivingLicenceExpiresOn,
    transportLicenceExpiresOn: patch.transportLicenceExpiresOn === undefined
      ? current.transportLicenceExpiresOn
      : patch.transportLicenceExpiresOn,
    memberUserId: patch.memberUserId === undefined ? current.memberUserId : patch.memberUserId,
    mustAccept: patch.mustAccept === undefined ? current.mustAccept : patch.mustAccept,
    archivedAt: current.archivedAt,
  })
}

async function lockDriver(transaction: TenantTransaction, driverId: string): Promise<Driver> {
  const selected = driverRows.parse(await transaction.execute(sql`
    select ${driverColumns}
    from app.drivers
    where id = ${driverId}
    for update
  `))
  const row = selected.rows[0]
  if (!row)
    throw new DriverNotFoundError()
  return toDriver(row)
}

function toDriver(row: z.infer<typeof driverRowSchema>): Driver {
  return driverSchema.parse({
    ...row,
    archivedAt: toArchivedAt(row.archivedAt),
  })
}

/**
 * node-pg may return a Date or a timestamp string. The API always uses ISO-8601 UTC.
 */
function toArchivedAt(value: unknown): string | null {
  if (value === null || value === undefined)
    return null
  if (value instanceof Date)
    return value.toISOString()
  if (typeof value === 'string') {
    const parsed = new Date(value)
    if (Number.isNaN(parsed.getTime()))
      throw new Error('Driver archived_at is not a timestamp.')
    return parsed.toISOString()
  }
  throw new Error('Driver archived_at is not a timestamp.')
}

/**
 * Run the assign read. Every failure becomes a fixed message.
 * Drizzle copies the bound parameters into `Error.message`, and that text
 * is not redacted, so the original error is never rethrown. A driver id
 * in that text would otherwise land in the log.
 */
function readDriverForAssign(transaction: TenantTransaction, query: SQL): Promise<unknown> {
  return hideDatabaseError(() => transaction.execute(query), 'Driver read failed')
}

/**
 * Run one insert or update. A unique member link, or the trigger refusing a
 * member, is a bad request. Every other failure becomes a fixed message.
 * Drizzle copies the bound parameters into `Error.message`, and that text
 * is not redacted, so the original error is never rethrown.
 */
async function writeDriver(transaction: TenantTransaction, query: SQL): Promise<unknown> {
  try {
    return await transaction.execute(query)
  }
  catch (error) {
    if (isMemberConstraint(error))
      throw new DriverInputError()
    throw new Error('Driver write failed')
  }
}

/**
 * Drizzle wraps the Postgres error. The outer message includes the bound
 * parameters, so it is never rethrown: a phone in that text would be logged.
 */
function isMemberConstraint(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    const code = 'code' in current ? current.code : undefined
    const message = 'message' in current && typeof current.message === 'string' ? current.message : ''
    if (code === '23505')
      return true
    if (code === '23514' && message.includes('driver member is not a driver of this tenant'))
      return true
    current = 'cause' in current ? current.cause : undefined
  }
  return false
}
