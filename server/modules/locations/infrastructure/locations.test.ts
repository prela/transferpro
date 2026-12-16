import type { SQL } from 'drizzle-orm'
import type { Location } from '../../../../shared'
import type { TenantTransaction } from '../../../core/index'
import { Writable } from 'node:stream'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, it, vi } from 'vitest'
import { LocationInputError } from '../../../../shared'
import { createLogger, handleLoggedError } from '../../../core/index'
import { addLocation, archiveStoredLocation, correctLocation, loadLocation, loadLocations, LocationArchivedError, LocationIataTakenError, LocationNotFoundError } from './locations'

const actorUserId = '7c2f1d4b-3333-4333-8333-333333333333'
const office = { role: 'dispatcher' }
const locationId = 'a1b2c3d4-5555-4555-8555-555555555555'
const name = 'Zračna luka Izmišljena'
const address = 'Dobrota bb, Brčici'
const dialect = new PgDialect()

const stored: Location = {
  id: locationId,
  name,
  kind: 'airport',
  address: null,
  iata: null,
  place: null,
  archivedAt: null,
}

const picked = { provider: 'google' as const, placeRef: 'ChIJoldPlace' }
const replacement = { provider: 'google' as const, placeRef: 'ChIJnewPlace' }

function asRow(location: Location) {
  return {
    id: location.id,
    name: location.name,
    kind: location.kind,
    address: location.address,
    iata: location.iata,
    placeProvider: location.place?.provider ?? null,
    placeRef: location.place?.placeRef ?? null,
    archivedAt: location.archivedAt,
  }
}

function fakeTransaction(
  locations: Location[],
  fail?: { code: string, message: string, constraint?: string },
) {
  const queries: Array<{ sql: string, params: unknown[] }> = []
  const transaction: TenantTransaction = {
    execute: vi.fn(async (query: SQL) => {
      const compiled = dialect.sqlToQuery(query)
      queries.push(compiled)
      const text = compiled.sql
      if (fail && (text.includes('insert') || (text.includes('update') && !text.includes('for update')))) {
        throw Object.assign(new Error(fail.message), {
          code: fail.code,
          constraint: fail.constraint,
          cause: new Error(fail.message),
        })
      }
      if (text.includes('insert into app.locations')) {
        return {
          rows: [{
            id: locationId,
            name: compiled.params[0],
            kind: compiled.params[1],
            address: compiled.params[2] ?? null,
            iata: compiled.params[3] ?? null,
            placeProvider: compiled.params[4] ?? null,
            placeRef: compiled.params[5] ?? null,
            archivedAt: null,
          }],
        }
      }
      if (text.includes('for update') || (text.includes('select') && text.includes('where id'))) {
        const id = compiled.params[0]
        return { rows: locations.filter(row => row.id === id).map(asRow) }
      }
      if (text.includes('set archived_at')) {
        const archived = asRow({ ...locations[0]!, archivedAt: '2026-10-05T10:00:00.000Z' })
        return { rows: [{ ...archived, archivedAt: new Date('2026-10-05T10:00:00.000Z') }] }
      }
      if (text.includes('update'))
        return { rows: [] }
      if (text.includes('from app.locations'))
        return { rows: locations.map(asRow) }
      return { rows: [] }
    }),
  }
  return { transaction, queries }
}

function auditPayloads(queries: Array<{ params: unknown[] }>): unknown[] {
  return queries
    .filter(query => typeof query.params[0] === 'string' && String(query.params[0]).startsWith('location.'))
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
  handleLoggedError(createLogger({ level: 'debug', destination }), error, 'req-location')
  return line
}

const input = {
  name,
  kind: 'airport' as const,
  address: null,
  iata: null,
  place: null,
}

it('adds a Location and records field names, not the name or the address', async () => {
  const { transaction, queries } = fakeTransaction([])
  await expect(addLocation(transaction, { role: 'dispatcher' }, actorUserId, { ...input, address })).resolves.toMatchObject({
    id: locationId,
    name,
    kind: 'airport',
    address,
    iata: null,
    archivedAt: null,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({
      locationId,
      fields: ['name', 'kind', 'address'],
    }),
  ])
  expect(JSON.stringify(auditPayloads(queries))).not.toContain(name)
  expect(JSON.stringify(auditPayloads(queries))).not.toContain(address)
})

it('omits address from the created fields when the line is blank', async () => {
  const { transaction, queries } = fakeTransaction([])
  await expect(addLocation(transaction, { role: 'dispatcher' }, actorUserId, input)).resolves.toMatchObject({ address: null })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, fields: ['name', 'kind'] }),
  ])
})

it('refuses a second active Location with the same airport code, and the message does not keep the code', async () => {
  const code = 'ZZZ'
  const { transaction } = fakeTransaction([], {
    code: '23505',
    constraint: 'locations_iata_active',
    message: `duplicate key ${code} locations_iata_active`,
  })
  const error = await addLocation(transaction, { role: 'dispatcher' }, actorUserId, { ...input, iata: code }).catch(caught => caught)
  expect(error).toBeInstanceOf(LocationIataTakenError)
  expect(String(error)).not.toContain(code)
  expect(logLine(error)).not.toContain(code)
})

it('replaces a write failure so the log line does not keep the address', async () => {
  const { transaction } = fakeTransaction([], {
    code: '23514',
    message: `check violation ${address}`,
  })
  const error = await addLocation(transaction, { role: 'dispatcher' }, actorUserId, { ...input, address }).catch(caught => caught)
  expect(error).toMatchObject({ message: 'Location write failed' })
  expect(String(error)).not.toContain(address)
  expect(String(error)).not.toContain(name)
  expect(logLine(error)).not.toContain(address)
})

it('lists the Locations the session returned, and the default list asks to hide archived rows', async () => {
  const live = fakeTransaction([stored])
  await expect(loadLocations(live.transaction, office, false)).resolves.toEqual([stored])
  expect(live.queries[0]?.sql).toContain('archived_at is null')

  const archived = { ...stored, archivedAt: '2026-10-05T10:00:00.000Z' }
  const all = fakeTransaction([stored, archived])
  await expect(loadLocations(all.transaction, office, true)).resolves.toEqual([stored, archived])
  expect(all.queries[0]?.sql).not.toContain('archived_at is null')
})

it('loads an archived Location by id, and a missing id is not found', async () => {
  const archived = { ...stored, archivedAt: '2026-10-05T10:00:00.000Z' }
  const { transaction } = fakeTransaction([archived])
  await expect(loadLocation(transaction, office, locationId)).resolves.toEqual(archived)
  const missing = fakeTransaction([])
  await expect(loadLocation(missing.transaction, office, locationId)).rejects.toBeInstanceOf(LocationNotFoundError)
})

it('records each corrected field by name, and not the name or the address', async () => {
  const nextName = 'Hotel Velen'
  const nextAddress = 'Ulica Primjera 12'
  const { transaction, queries } = fakeTransaction([stored])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, {
    name: nextName,
    kind: 'hotel',
    address: nextAddress,
  })).resolves.toMatchObject({
    name: nextName,
    kind: 'hotel',
    address: nextAddress,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, field: 'name' }),
    JSON.stringify({ locationId, field: 'kind' }),
    JSON.stringify({ locationId, field: 'address' }),
  ])
  const text = JSON.stringify(auditPayloads(queries))
  expect(text).not.toContain(name)
  expect(text).not.toContain(nextName)
  expect(text).not.toContain(nextAddress)
})

it('writes nothing when the correction matches the row', async () => {
  const { transaction, queries } = fakeTransaction([{ ...stored, address }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { name, address })).resolves.toMatchObject({ address })
  expect(queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(queries)).toEqual([])
})

it('records clearing an address by field name, not the text', async () => {
  const { transaction, queries } = fakeTransaction([{ ...stored, address }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { address: null })).resolves.toMatchObject({
    address: null,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, field: 'address' }),
  ])
  expect(JSON.stringify(auditPayloads(queries))).not.toContain(address)
})

it('archives a Location without storing the name, and a second archive writes nothing', async () => {
  const { transaction, queries } = fakeTransaction([stored])
  const archived = await archiveStoredLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId)
  expect(archived.archivedAt).toBe('2026-10-05T10:00:00.000Z')
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId }),
  ])
  expect(JSON.stringify(auditPayloads(queries))).not.toContain(name)

  const already = fakeTransaction([{ ...stored, archivedAt: '2026-10-05T10:00:00.000Z' }])
  await expect(archiveStoredLocation(already.transaction, { role: 'dispatcher' }, actorUserId, locationId)).resolves.toMatchObject({
    archivedAt: '2026-10-05T10:00:00.000Z',
  })
  expect(already.queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(already.queries)).toEqual([])
})

it('does not find a Location the session cannot see', async () => {
  const { transaction, queries } = fakeTransaction([])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { kind: 'hotel' })).rejects.toBeInstanceOf(LocationNotFoundError)
  expect(auditPayloads(queries)).toEqual([])
})

it('stores an airport code in uppercase and names the field, not the code', async () => {
  const { transaction, queries } = fakeTransaction([])
  await expect(addLocation(transaction, { role: 'dispatcher' }, actorUserId, { ...input, iata: 'ZZZ' })).resolves.toMatchObject({
    iata: 'ZZZ',
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, fields: ['name', 'kind', 'iata'] }),
  ])
  expect(JSON.stringify(auditPayloads(queries))).not.toContain('ZZZ')
})

it('clears a blank code and records the field name', async () => {
  const { transaction, queries } = fakeTransaction([{ ...stored, iata: 'ZZZ' }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { iata: null })).resolves.toMatchObject({
    iata: null,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, field: 'iata' }),
  ])
  expect(JSON.stringify(auditPayloads(queries))).not.toContain('ZZZ')
})

it('writes nothing when the code is already the same', async () => {
  const { transaction, queries } = fakeTransaction([{ ...stored, iata: 'ZZZ' }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { iata: 'ZZZ' })).resolves.toMatchObject({
    iata: 'ZZZ',
  })
  expect(queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(queries)).toEqual([])
})

it('refuses a code on a hotel and writes nothing', async () => {
  const hotel = { ...stored, kind: 'hotel' as const }
  const { transaction, queries } = fakeTransaction([hotel])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { iata: 'ZZZ' })).rejects.toBeInstanceOf(LocationInputError)
  expect(queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(queries)).toEqual([])
})

it('clears the code when the kind leaves airport, in that same change', async () => {
  const { transaction, queries } = fakeTransaction([{ ...stored, iata: 'ZZZ' }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { kind: 'hotel' })).resolves.toMatchObject({
    kind: 'hotel',
    iata: null,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, field: 'kind' }),
    JSON.stringify({ locationId, field: 'iata' }),
  ])
  expect(JSON.stringify(auditPayloads(queries))).not.toContain('ZZZ')
})

it('stores a picked place with the address and records placeRef by name only', async () => {
  const { transaction, queries } = fakeTransaction([])
  await expect(addLocation(transaction, { role: 'dispatcher' }, actorUserId, { ...input, address, place: picked })).resolves.toMatchObject({
    address,
    place: picked,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({
      locationId,
      fields: ['name', 'kind', 'address', 'placeRef'],
    }),
  ])
  const text = JSON.stringify(auditPayloads(queries))
  expect(text).not.toContain(address)
  expect(text).not.toContain(picked.placeRef)
  expect(text).not.toContain(picked.provider)
})

it('drops the place when the address is edited by hand', async () => {
  const nextAddress = 'Ulica Primjera 12'
  const { transaction, queries } = fakeTransaction([{ ...stored, address, place: picked }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { address: nextAddress })).resolves.toMatchObject({
    address: nextAddress,
    place: null,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, field: 'address' }),
    JSON.stringify({ locationId, field: 'placeRef' }),
  ])
  const text = JSON.stringify(auditPayloads(queries))
  expect(text).not.toContain(address)
  expect(text).not.toContain(nextAddress)
  expect(text).not.toContain(picked.placeRef)
})

it('drops the place when the address is cleared', async () => {
  const { transaction, queries } = fakeTransaction([{ ...stored, address, place: picked }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { address: null })).resolves.toMatchObject({
    address: null,
    place: null,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, field: 'address' }),
    JSON.stringify({ locationId, field: 'placeRef' }),
  ])
  expect(JSON.stringify(auditPayloads(queries))).not.toContain(picked.placeRef)
})

it('replaces the place when a new one is picked', async () => {
  const nextAddress = 'Put od Republike 9'
  const { transaction, queries } = fakeTransaction([{ ...stored, address, place: picked }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, {
    address: nextAddress,
    place: replacement,
  })).resolves.toMatchObject({
    address: nextAddress,
    place: replacement,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, field: 'address' }),
    JSON.stringify({ locationId, field: 'placeRef' }),
  ])
  const text = JSON.stringify(auditPayloads(queries))
  expect(text).not.toContain(picked.placeRef)
  expect(text).not.toContain(replacement.placeRef)
  expect(text).not.toContain(nextAddress)
})

it('refuses a place without an address and writes nothing', async () => {
  const { transaction, queries } = fakeTransaction([{ ...stored, address, place: picked }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, {
    address: null,
    place: replacement,
  })).rejects.toBeInstanceOf(LocationInputError)
  expect(queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(queries)).toEqual([])
})

it('keeps the place when the correction does not change the address', async () => {
  const { transaction, queries } = fakeTransaction([{ ...stored, address, place: picked }])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { name: 'Hotel Velen' })).resolves.toMatchObject({
    name: 'Hotel Velen',
    address,
    place: picked,
  })
  expect(auditPayloads(queries)).toEqual([
    JSON.stringify({ locationId, field: 'name' }),
  ])
  expect(JSON.stringify(auditPayloads(queries))).not.toContain(picked.placeRef)
})

function writeSql(queries: Array<{ sql: string, params: unknown[] }>, kind: 'insert' | 'update') {
  const marker = kind === 'insert' ? 'insert into app.locations' : 'update app.locations'
  const query = queries.find(entry => entry.sql.includes(marker))
  if (!query)
    throw new Error(`missing ${kind}`)
  return query
}

it('stamps place_ref_checked_at on a pick and leaves it null for a typed address', async () => {
  const pickedWrite = fakeTransaction([])
  await addLocation(pickedWrite.transaction, { role: 'dispatcher' }, actorUserId, { ...input, address, place: picked })
  const pickedSql = writeSql(pickedWrite.queries, 'insert')
  expect(pickedSql.sql).toContain('place_ref_checked_at')
  expect(pickedSql.sql).toContain('now()')
  expect(pickedSql.params).toContain(picked.placeRef)

  const typed = fakeTransaction([])
  await addLocation(typed.transaction, { role: 'dispatcher' }, actorUserId, { ...input, address })
  const typedSql = writeSql(typed.queries, 'insert')
  expect(typedSql.sql).toContain('when')
  expect(typedSql.params.filter(value => value === picked.placeRef)).toEqual([])
})

it('stamps a new pick, clears a hand edit, and keeps the time when the reference stays', async () => {
  const again = fakeTransaction([{ ...stored, address, place: picked }])
  await correctLocation(again.transaction, { role: 'dispatcher' }, actorUserId, locationId, {
    address: 'Put od Republike 9',
    place: replacement,
  })
  const pickedSql = writeSql(again.queries, 'update')
  expect(pickedSql.sql).toContain('place_ref_checked_at')
  expect(pickedSql.sql).toContain('is not distinct from')
  expect(pickedSql.sql).toContain('then place_ref_checked_at')
  expect(pickedSql.sql).toContain('else now()')
  expect(pickedSql.params).toContain(replacement.placeRef)

  const edited = fakeTransaction([{ ...stored, address, place: picked }])
  await correctLocation(edited.transaction, { role: 'dispatcher' }, actorUserId, locationId, { address: 'Ulica Primjera 12' })
  const clearedSql = writeSql(edited.queries, 'update')
  expect(clearedSql.params).toContain(null)
  expect(clearedSql.params).not.toContain(picked.placeRef)

  const kept = fakeTransaction([{ ...stored, address, place: picked }])
  await correctLocation(kept.transaction, { role: 'dispatcher' }, actorUserId, locationId, { name: 'Hotel Velen' })
  const keptSql = writeSql(kept.queries, 'update')
  expect(keptSql.sql).toContain('is not distinct from')
  expect(keptSql.params).toContain(picked.placeRef)
})

it('refuses a correction of an archived Location and writes nothing', async () => {
  const archived = { ...stored, archivedAt: '2026-10-05T10:00:00.000Z' }
  const { transaction, queries } = fakeTransaction([archived])
  await expect(correctLocation(transaction, { role: 'dispatcher' }, actorUserId, locationId, { iata: 'ZZZ' })).rejects.toBeInstanceOf(LocationArchivedError)
  expect(queries.filter(query => query.sql.includes('update') && !query.sql.includes('for update'))).toEqual([])
  expect(auditPayloads(queries)).toEqual([])
})
