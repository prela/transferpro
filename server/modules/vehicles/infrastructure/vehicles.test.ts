import type { SQL } from 'drizzle-orm'
import type { Vehicle } from '../../../../shared'
import type { TenantTransaction } from '../../../core/index'
import { Writable } from 'node:stream'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it, vi } from 'vitest'
import { VehicleInputError } from '../../../../shared'
import { createLogger, handleLoggedError } from '../../../core/index'
import { addVehicle, archiveStoredVehicle, correctVehicle, loadVehicle, loadVehicles, VehicleArchivedError, VehicleArchivedPlateError, VehicleNotFoundError, VehiclePlateTakenError, vehiclePresenceForAssign } from './vehicles'

const actorUserId = '7c2f1d4b-3333-4333-8333-333333333333'
const office = { role: 'dispatcher' }
const vehicleId = 'a1b2c3d4-5555-4555-8555-555555555555'
const plate = 'DU123AB'
const dialect = new PgDialect()

const stored: Vehicle = {
  id: vehicleId,
  registrationPlate: plate,
  kind: 'fixed',
  registrationExpiresOn: '2027-06-01',
  technicalInspectionExpiresOn: '2028-01-31',
  insuranceExpiresOn: '2029-03-03',
  description: null,
  seatCount: 8,
  archivedAt: null,
}

function fakeTransaction(
  vehicles: Vehicle[],
  fail?: { code: string, message: string, constraint?: string, sql?: string },
) {
  const queries: Array<{ sql: string, params: unknown[] }> = []
  const transaction: TenantTransaction = {
    execute: vi.fn(async (query: SQL) => {
      const compiled = dialect.sqlToQuery(query)
      queries.push(compiled)
      const text = compiled.sql
      if (fail) {
        const matchesWrite = text.includes('insert') || (text.includes('update') && !text.includes('for update'))
        if (fail.sql ? text.includes(fail.sql) : matchesWrite) {
          const cause = Object.assign(new Error('duplicate'), {
            code: fail.code,
            constraint: fail.constraint,
            detail: `Failing row contains (${plate})`,
          })
          throw Object.assign(new Error(fail.message), { cause })
        }
      }
      if (text.includes('insert')) {
        return {
          rows: [{
            id: vehicleId,
            registrationPlate: compiled.params[0],
            kind: compiled.params[1],
            registrationExpiresOn: compiled.params[2],
            technicalInspectionExpiresOn: compiled.params[3],
            insuranceExpiresOn: compiled.params[4],
            description: compiled.params[5] ?? null,
            seatCount: compiled.params[6],
            archivedAt: null,
          }],
        }
      }
      if (text.includes('registration_plate =') && text.includes('archived_at is not null')) {
        const plate = compiled.params[0]
        const excludeId = compiled.params[1]
        return {
          rows: vehicles.filter(row =>
            row.archivedAt !== null && row.registrationPlate === plate && row.id !== excludeId),
        }
      }
      if (text.includes('registration_plate =') && text.includes('archived_at is null') && !text.includes('insert')) {
        const plate = compiled.params[0]
        const excludeId = compiled.params[1]
        return {
          rows: vehicles.filter(row =>
            row.archivedAt === null && row.registrationPlate === plate && row.id !== excludeId),
        }
      }
      if (text.includes('for update')) {
        const id = compiled.params[0]
        return { rows: vehicles.filter(row => row.id === id) }
      }
      if (text.includes('update') && text.includes('archived_at')) {
        const archived = { ...vehicles[0]!, archivedAt: new Date('2026-10-05T10:00:00.000Z') }
        return { rows: [archived] }
      }
      if (text.includes('update'))
        return { rows: [] }
      if (text.includes('where id =') && !text.includes('for update')) {
        const id = compiled.params[0]
        return { rows: vehicles.filter(row => row.id === id) }
      }
      if (text.includes('vehicles'))
        return { rows: vehicles }
      return { rows: [] }
    }),
  }
  return { transaction, queries }
}

function auditPayloads(queries: Array<{ params: unknown[] }>): unknown[] {
  return queries
    .filter(query => typeof query.params[0] === 'string' && String(query.params[0]).startsWith('vehicle.'))
    .map(query => query.params[3])
}

function logLine(error: unknown): string {
  let line = ''
  const destination: Writable = new Writable({
    write(chunk, _encoding, callback) {
      line += String(chunk)
      callback()
    },
  })
  handleLoggedError(createLogger({ level: 'debug', destination }), error, 'req-vehicle')
  return line
}

const input = {
  registrationPlate: plate,
  kind: 'fixed' as const,
  registrationExpiresOn: '2027-06-01',
  technicalInspectionExpiresOn: '2028-01-31',
  insuranceExpiresOn: '2029-03-03',
  description: null,
  seatCount: 8,
}

it('adds a Vehicle and records field names, not the plate or the dates', async () => {
  const { transaction, queries } = fakeTransaction([])
  await expect(addVehicle(transaction, { role: 'dispatcher' }, actorUserId, input)).resolves.toEqual(stored)
  const created = auditPayloads(queries)
  expect(created).toEqual([
    JSON.stringify({
      vehicleId,
      fields: ['registrationPlate', 'kind', 'registrationExpiresOn', 'technicalInspectionExpiresOn', 'insuranceExpiresOn', 'seatCount'],
    }),
  ])
  expect(JSON.stringify(created)).not.toContain(plate)
  expect(JSON.stringify(created)).not.toContain('2027-06-01')
})

it('drops a live-plate unique violation so the log line does not keep the plate', async () => {
  const { transaction } = fakeTransaction([], {
    code: '23505',
    constraint: 'vehicles_plate_active',
    message: `duplicate key ${plate} vehicles_plate_active`,
  })
  const error = await addVehicle(transaction, { role: 'dispatcher' }, actorUserId, input).catch(caught => caught)
  expect(error).toBeInstanceOf(VehiclePlateTakenError)
  expect(error).toMatchObject({ message: 'Conflict', statusCode: 409 })
  expect(JSON.stringify(error)).not.toContain(plate)
  expect(logLine(error)).not.toContain(plate)
})

it('replaces any other write failure so the log line does not keep the plate', async () => {
  const { transaction } = fakeTransaction([], {
    code: '22008',
    message: `invalid input ${plate}`,
  })
  const error = await addVehicle(transaction, { role: 'dispatcher' }, actorUserId, input).catch(caught => caught)
  expect(error).toMatchObject({ message: 'Vehicle write failed' })
  expect(error).not.toBeInstanceOf(VehicleInputError)
  expect(String(error)).not.toContain(plate)
  expect(logLine(error)).not.toContain(plate)
})

it('lists the Vehicles the session returned', async () => {
  const { transaction } = fakeTransaction([stored])
  await expect(loadVehicles(transaction, office, false)).resolves.toEqual([stored])
})

it('loads an archived Vehicle by id, and a missing id is not found', async () => {
  const archived = { ...stored, archivedAt: '2026-10-05T10:00:00.000Z' }
  const { transaction } = fakeTransaction([archived])
  await expect(loadVehicle(transaction, office, vehicleId)).resolves.toEqual(archived)
  const missing = fakeTransaction([])
  await expect(loadVehicle(missing.transaction, office, vehicleId)).rejects.toBeInstanceOf(VehicleNotFoundError)
})

it('records each corrected field by name, and not the plate or the date', async () => {
  const { transaction, queries } = fakeTransaction([stored])
  await expect(correctVehicle(transaction, { role: 'dispatcher' }, actorUserId, vehicleId, {
    registrationPlate: 'ZG111AA',
    kind: 'occasional',
    registrationExpiresOn: '2030-04-04',
  })).resolves.toMatchObject({
    registrationPlate: 'ZG111AA',
    kind: 'occasional',
    registrationExpiresOn: '2030-04-04',
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ vehicleId, field: 'registrationPlate' }),
    JSON.stringify({ vehicleId, field: 'kind' }),
    JSON.stringify({ vehicleId, field: 'registrationExpiresOn' }),
  ])
  const text = JSON.stringify(auditPayloads(queries))
  expect(text).not.toContain(plate)
  expect(text).not.toContain('ZG111AA')
  expect(text).not.toContain('2030-04-04')
})

it('writes nothing when the correction matches the row', async () => {
  const { transaction, queries } = fakeTransaction([stored])
  await expect(correctVehicle(transaction, { role: 'dispatcher' }, actorUserId, vehicleId, { registrationPlate: plate })).resolves.toEqual(stored)
  expect(queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(queries)).toEqual([])
})

it('archives a Vehicle without storing the plate, and a second archive writes nothing', async () => {
  const { transaction, queries } = fakeTransaction([stored])
  const archived = await archiveStoredVehicle(transaction, { role: 'dispatcher' }, actorUserId, vehicleId)
  expect(archived.archivedAt).toBe('2026-10-05T10:00:00.000Z')
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ vehicleId }),
  ])
  expect(JSON.stringify(auditPayloads(queries))).not.toContain(plate)

  const already = fakeTransaction([{ ...stored, archivedAt: '2026-10-05T10:00:00.000Z' }])
  await expect(archiveStoredVehicle(already.transaction, { role: 'dispatcher' }, actorUserId, vehicleId)).resolves.toMatchObject({
    archivedAt: '2026-10-05T10:00:00.000Z',
  })
  expect(already.queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(already.queries)).toEqual([])
})

it('does not find a Vehicle the session cannot see', async () => {
  const { transaction, queries } = fakeTransaction([])
  await expect(correctVehicle(transaction, { role: 'dispatcher' }, actorUserId, vehicleId, { kind: 'occasional' })).rejects.toBeInstanceOf(VehicleNotFoundError)
  expect(auditPayloads(queries)).toEqual([])
})

it('refuses a correction of an archived Vehicle and writes nothing', async () => {
  const archived = { ...stored, archivedAt: '2026-10-05T10:00:00.000Z' }
  const { transaction, queries } = fakeTransaction([archived])
  await expect(correctVehicle(transaction, { role: 'dispatcher' }, actorUserId, vehicleId, { kind: 'occasional' })).rejects.toBeInstanceOf(VehicleArchivedError)
  expect(queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(queries)).toEqual([])
})

it('refuses a plate change to one held only by an archived Vehicle', async () => {
  const archivedId = 'b2c3d4e5-6666-4666-8666-666666666666'
  const archived = {
    ...stored,
    id: archivedId,
    registrationPlate: 'ZG111AA',
    archivedAt: '2026-10-05T10:00:00.000Z',
  }
  const live = { ...stored, registrationPlate: 'ST222CC' }
  const { transaction, queries } = fakeTransaction([archived, live])
  await expect(correctVehicle(transaction, { role: 'dispatcher' }, actorUserId, vehicleId, { registrationPlate: 'ZG111AA' })).rejects.toBeInstanceOf(VehicleArchivedPlateError)
  expect(queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(queries)).toEqual([])
})

it('records a description by field name, not the text', async () => {
  const note = 'Mercedes Vito 8+1, crni'
  const { transaction, queries } = fakeTransaction([])
  await expect(addVehicle(transaction, { role: 'dispatcher' }, actorUserId, { ...input, description: note })).resolves.toMatchObject({
    description: note,
  })
  expect(auditPayloads(queries)[0]).toContain('description')
  expect(JSON.stringify(auditPayloads(queries))).not.toContain(note)
})

it('replaces an assign read failure so the log line does not keep the vehicle id', async () => {
  const { transaction } = fakeTransaction([stored], {
    code: '57014',
    message: `cancel ${vehicleId}`,
    sql: 'for share',
  })
  const error = await vehiclePresenceForAssign(transaction, office, vehicleId).catch(caught => caught)
  expect(error).toMatchObject({ message: 'Vehicle read failed' })
  expect(String(error)).not.toContain(vehicleId)
  expect(logLine(error)).not.toContain(vehicleId)
})
