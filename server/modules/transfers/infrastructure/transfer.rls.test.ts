import { loadEnvFile } from 'node:process'
import pg from 'pg'
import { afterAll, beforeAll, expect, it } from 'vitest'

loadEnvFile('.env')
loadEnvFile('.env.migrate')

/**
 * RLS seam: a fake cannot prove Tenant A is hidden from Tenant B.
 * The observation is the rows and the errors, not the policy text.
 */
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl)
  throw new Error('DATABASE_URL is required (the transferpro_app role)')

const migrateUrl = process.env.DATABASE_MIGRATE_URL
if (!migrateUrl)
  throw new Error('DATABASE_MIGRATE_URL is required (the transferpro_owner role)')

const pool = new pg.Pool({ connectionString: databaseUrl })
const ownerPool = new pg.Pool({ connectionString: migrateUrl })

const tenantA = 'd1d1d1d1-d1d1-41d1-81d1-d1d1d1d1d1d1'
const tenantB = 'd2d2d2d2-d2d2-42d2-82d2-d2d2d2d2d2d2'

/**
 * Rides go first. An assigned Ride names a Driver and a Vehicle, and a later
 * migration refuses an assigned Ride that is missing either. The same deletes
 * run after the file so a run cannot leave those rows behind.
 */
async function deleteTransferFixtures(owner: pg.PoolClient): Promise<void> {
  await owner.query('delete from app.mail_outbox where tenant_id in ($1, $2)', [tenantA, tenantB])
  await owner.query('delete from app.ride_alert where tenant_id in ($1, $2)', [tenantA, tenantB])
  await owner.query('delete from app.rides where tenant_id in ($1, $2)', [tenantA, tenantB])
  await owner.query('delete from app.roster where tenant_id in ($1, $2)', [tenantA, tenantB])
  await owner.query('delete from app.transfers where tenant_id in ($1, $2)', [tenantA, tenantB])
  await owner.query('delete from app.drivers where tenant_id in ($1, $2)', [tenantA, tenantB])
  await owner.query('delete from app.vehicles where tenant_id in ($1, $2)', [tenantA, tenantB])
  await owner.query('delete from app.locations where tenant_id in ($1, $2)', [tenantA, tenantB])
  await owner.query('delete from app.clients where tenant_id in ($1, $2)', [tenantA, tenantB])
}

beforeAll(async () => {
  const owner = await ownerPool.connect()
  try {
    await deleteTransferFixtures(owner)
  }
  finally {
    owner.release()
  }
})

afterAll(async () => {
  const owner = await ownerPool.connect()
  try {
    await deleteTransferFixtures(owner)
  }
  finally {
    owner.release()
    await pool.end()
    await ownerPool.end()
  }
})

async function withTenant<T>(
  tenantId: string,
  run: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query('select set_config(\'app.tenant_id\', $1, true)', [tenantId])
    const result = await run(client)
    await client.query('commit')
    return result
  }
  catch (error) {
    await client.query('rollback')
    throw error
  }
  finally {
    client.release()
  }
}

const transferInsert = `
  insert into app.transfers (
    client_id, pickup_at, start_location_id, end_location_id,
    passenger_count, guest_name, flight_number, price, payment,
    airport_mark, luggage_count, child_seat_count, note, external_id
  ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, gen_random_uuid()::text)
`

it('forces row level security on transfers and rides', async () => {
  const client = await pool.connect()
  try {
    const seen = await client.query<{ relname: string, relrowsecurity: boolean, relforcerowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'app' and c.relname in ('transfers', 'rides', 'ride_alert')
       order by c.relname`,
    )
    expect(seen.rows).toEqual([
      { relname: 'ride_alert', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'rides', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'transfers', relrowsecurity: true, relforcerowsecurity: true },
    ])
  }
  finally {
    client.release()
  }
})

it('tenant B cannot read or write Tenant A decline alerts', async () => {
  const seeded = await withTenant(tenantA, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Agencija Odbij', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Polazak Odbij', 'address') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Dolazak Odbij', 'hotel') returning id`,
    )
    const driver = await client.query<{ id: string }>(
      `insert into app.drivers (name, kind, phone, driving_licence_expires_on, transport_licence_expires_on)
       values ('Marko Odbij', 'own', '+385911110861', '2030-01-01', '2030-01-01') returning id`,
    )
    const transfer = await client.query<{ id: string }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, price, payment, airport_mark, luggage_count, child_seat_count, external_id
      ) values ($1, '2026-10-06T22:30:00.000Z', $2, $3, 1, 'Gost Odbij', 10.00, 'cash', false, 0, 0, gen_random_uuid()::text)
      returning id`,
      [clientRow.rows[0]?.id, start.rows[0]?.id, end.rows[0]?.id],
    )
    const ride = await client.query<{ id: string }>(
      `insert into app.rides (transfer_id, state) values ($1, 'unassigned') returning id`,
      [transfer.rows[0]?.id],
    )
    const alert = await client.query<{ id: string }>(
      `insert into app.ride_alert (ride_id, driver_id, kind) values ($1, $2, 'declined') returning id`,
      [ride.rows[0]?.id, driver.rows[0]?.id],
    )
    return { alertId: alert.rows[0]?.id, rideId: ride.rows[0]?.id, driverId: driver.rows[0]?.id }
  })

  const seenByB = await withTenant(tenantB, async (client) => {
    return client.query('select id from app.ride_alert')
  })
  expect(seenByB.rows).toEqual([])

  await expect(withTenant(tenantB, async (client) => {
    await client.query(`update app.ride_alert set kind = 'declined'`)
  })).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantB, client => client.query(
    `insert into app.ride_alert (ride_id, driver_id, kind) values ($1, $2, 'declined')`,
    [seeded.rideId, seeded.driverId],
  ))).rejects.toThrow()
  await expect(withTenant(tenantA, client => client.query('delete from app.ride_alert'))).rejects.toMatchObject({ code: '42501' })
  expect(seeded.alertId).toEqual(expect.any(String))

  const owner = await ownerPool.connect()
  try {
    await deleteTransferFixtures(owner)
  }
  finally {
    owner.release()
  }
})

it('tenant B cannot read or change Tenant A transfers or rides, and a second Ride is refused', async () => {
  const seeded = await withTenant(tenantA, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Agencija Mora', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Zračna luka Izmišljena', 'airport') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Hotel Park', 'hotel') returning id`,
    )
    const transfer = await client.query<{ id: string }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, flight_number, price, payment,
        airport_mark, luggage_count, child_seat_count, note, tabla, external_id
      ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, gen_random_uuid()::text)
      returning id`,
      [
        clientRow.rows[0]?.id,
        '2026-10-06T22:30:00.000Z',
        start.rows[0]?.id,
        end.rows[0]?.id,
        2,
        'Ana Anić',
        'OU 384',
        '42.50',
        'invoice_to_agency',
        false,
        1,
        0,
        null,
        'GOSPOĐA HORVAT',
      ],
    )
    const ride = await client.query<{ id: string, state: string, driver_id: string | null, vehicle_id: string | null }>(
      `insert into app.rides (transfer_id, state) values ($1, 'unassigned') returning id, state, driver_id, vehicle_id`,
      [transfer.rows[0]?.id],
    )
    return {
      clientId: clientRow.rows[0]?.id,
      transferId: transfer.rows[0]?.id,
      ride: ride.rows[0],
    }
  })
  expect(seeded.ride).toEqual({
    id: expect.any(String),
    state: 'unassigned',
    driver_id: null,
    vehicle_id: null,
  })

  const seenByB = await withTenant(tenantB, async (client) => {
    const transfers = await client.query('select guest_name, tabla from app.transfers')
    const rides = await client.query('select state from app.rides')
    const updated = await client.query(`update app.transfers set payment = 'cash'`)
    const updatedRide = await client.query(`update app.rides set state = 'cancelled'`)
    return {
      transfers: transfers.rows,
      rides: rides.rows,
      updated: updated.rowCount,
      updatedRide: updatedRide.rowCount,
    }
  })
  expect(seenByB.transfers).toEqual([])
  expect(seenByB.rides).toEqual([])
  expect(seenByB.updated).toBe(0)
  expect(seenByB.updatedRide).toBe(0)

  await expect(withTenant(tenantB, client =>
    client.query(
      `insert into app.transfers (tenant_id, client_id, pickup_at, start_location_id, end_location_id, passenger_count, guest_name, price, payment, airport_mark, luggage_count, child_seat_count, external_id)
       values ($1, $2, '2026-10-06T10:00:00.000Z', $2, $2, 1, 'Skriveno', 10, 'cash', false, 0, 0, gen_random_uuid()::text)`,
      [tenantA, seeded.clientId],
    ))).rejects.toMatchObject({ code: '42501' })

  await expect(withTenant(tenantA, client =>
    client.query('update app.transfers set tenant_id = $1', [tenantB]))).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantA, client =>
    client.query('update app.rides set tenant_id = $1', [tenantB]))).rejects.toMatchObject({ code: '42501' })

  await expect(withTenant(tenantA, client => client.query('delete from app.rides'))).rejects.toMatchObject({ code: '42501' })
  await expect(withTenant(tenantA, client => client.query('delete from app.transfers'))).rejects.toMatchObject({ code: '42501' })

  await expect(withTenant(tenantA, client =>
    client.query(
      `insert into app.rides (transfer_id, state) values ($1, 'unassigned')`,
      [seeded.transferId],
    ))).rejects.toMatchObject({ code: '23505' })

  const seenByA = await withTenant(tenantA, async (client) => {
    return client.query(`select guest_name, payment, airport_mark, tabla from app.transfers`)
  })
  expect(seenByA.rows).toEqual([{
    guest_name: 'Ana Anić',
    payment: 'invoice_to_agency',
    airport_mark: false,
    tabla: 'GOSPOĐA HORVAT',
  }])
})

it('tenant B cannot read a Client reference stored by Tenant A', async () => {
  const seeded = await withTenant(tenantA, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Agencija Referenca', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Polazak Referenca', 'address') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Dolazak Referenca', 'hotel') returning id`,
    )
    const transfer = await client.query<{ client_reference: string | null }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, price, payment, airport_mark,
        luggage_count, child_seat_count, client_reference, external_id
      ) values ($1, '2026-10-06T10:00:00.000Z', $2, $3, 1, 'Ana Anić', 10, 'cash', false, 0, 0, 'V-19', gen_random_uuid()::text)
      returning client_reference`,
      [clientRow.rows[0]?.id, start.rows[0]?.id, end.rows[0]?.id],
    )
    return transfer.rows[0]?.client_reference
  })
  expect(seeded).toBe('V-19')

  const seenByB = await withTenant(tenantB, client => client.query(
    `select client_reference from app.transfers where client_reference = 'V-19'`,
  ))
  expect(seenByB.rows).toEqual([])

  const seenByA = await withTenant(tenantA, client => client.query(
    `select client_reference from app.transfers where client_reference = 'V-19'`,
  ))
  expect(seenByA.rows).toEqual([{ client_reference: 'V-19' }])

  await expect(withTenant(tenantA, async (client) => {
    const ids = await client.query<{ client_id: string, start_location_id: string, end_location_id: string }>(
      `select client_id, start_location_id, end_location_id from app.transfers limit 1`,
    )
    const row = ids.rows[0]
    return client.query(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, price, payment, airport_mark,
        luggage_count, child_seat_count, client_reference, external_id
      ) values ($1, '2026-10-06T11:00:00.000Z', $2, $3, 1, 'Ana Anić', 10, 'cash', false, 0, 0, $4, gen_random_uuid()::text)`,
      [row?.client_id, row?.start_location_id, row?.end_location_id, `  V-19  `],
    )
  })).rejects.toMatchObject({ code: '23514' })
})

it('reserves the Ride states and refuses a bad fare, a bad count, and a Driver on an unassigned Ride', async () => {
  const ids = await withTenant(tenantA, async (client) => {
    const clientRow = await client.query<{ id: string }>(`select id from app.clients limit 1`)
    const locations = await client.query<{ id: string }>(`select id from app.locations order by name`)
    return {
      clientId: clientRow.rows[0]?.id,
      startLocationId: locations.rows[0]?.id,
      endLocationId: locations.rows[1]?.id,
    }
  })

  await expect(withTenant(tenantA, client =>
    client.query(transferInsert, [
      ids.clientId,
      '2026-10-06T12:00:00.000Z',
      ids.startLocationId,
      ids.endLocationId,
      0,
      'Ana Anić',
      null,
      '10.00',
      'cash',
      false,
      0,
      0,
      null,
    ]))).rejects.toMatchObject({ code: '23514' })

  await expect(withTenant(tenantA, client =>
    client.query(transferInsert, [
      ids.clientId,
      '2026-10-06T12:00:00.000Z',
      ids.startLocationId,
      ids.endLocationId,
      1,
      'Ana Anić',
      null,
      '-1.00',
      'cash',
      false,
      0,
      0,
      null,
    ]))).rejects.toMatchObject({ code: '23514' })

  let assignedDriverId = ''
  const reserved = await withTenant(tenantA, async (client) => {
    const transfer = await client.query<{ id: string }>(
      `${transferInsert} returning id`,
      [
        ids.clientId,
        '2026-10-06T12:00:00.000Z',
        ids.startLocationId,
        ids.endLocationId,
        1,
        'Ana Anić',
        null,
        '10.00',
        'card',
        true,
        0,
        0,
        null,
      ],
    )
    const ride = await client.query<{ id: string }>(
      `insert into app.rides (transfer_id, state) values ($1, 'unassigned') returning id`,
      [transfer.rows[0]?.id],
    )
    // `assigned` requires a same-tenant Driver, Vehicle, and must-accept copy.
    const driver = await client.query<{ id: string }>(
      `insert into app.drivers (name, kind, phone, driving_licence_expires_on, transport_licence_expires_on)
       values ('Marko Vozač', 'own', '+385910000001', '2030-01-01', '2030-01-01') returning id`,
    )
    const vehicle = await client.query<{ id: string }>(
      `insert into app.vehicles (
         registration_plate, kind, registration_expires_on, technical_inspection_expires_on, insurance_expires_on
       ) values ('ST1234AA', 'fixed', '2030-01-01', '2030-01-01', '2030-01-01') returning id`,
    )
    await client.query(
      `update app.rides
       set state = 'assigned', driver_id = $2, vehicle_id = $3, must_accept = false
       where id = $1`,
      [ride.rows[0]?.id, driver.rows[0]?.id, vehicle.rows[0]?.id],
    )
    const state = await client.query<{ state: string }>(`select state from app.rides where id = $1`, [ride.rows[0]?.id])
    assignedDriverId = driver.rows[0]?.id ?? ''
    return state.rows[0]?.state
  })
  expect(reserved).toBe('assigned')

  await expect(withTenant(tenantA, client =>
    client.query(`update app.rides set state = 'teleported'`))).rejects.toMatchObject({ code: '23514' })

  await expect(withTenant(tenantA, client =>
    client.query(
      `update app.rides set state = 'unassigned', driver_id = $1 where state = 'unassigned'`,
      [assignedDriverId],
    ))).rejects.toMatchObject({ code: '23514' })
})

it('refuses a Transfer that names another Tenant\'s Client or Location, and a Ride that names another Tenant\'s Transfer', async () => {
  const foreign = await withTenant(tenantA, async (client) => {
    const clientRow = await client.query<{ id: string }>(`select id from app.clients limit 1`)
    const locations = await client.query<{ id: string }>(`select id from app.locations order by name`)
    // No Ride on this Transfer. rides.transfer_id is unique, so a second Ride
    // would fail 23505 before the composite foreign key could.
    const transfer = await client.query<{ id: string }>(
      `${transferInsert} returning id`,
      [
        clientRow.rows[0]?.id,
        '2026-10-06T18:00:00.000Z',
        locations.rows[0]?.id,
        locations.rows[1]?.id,
        1,
        'Ana Anić',
        null,
        '10.00',
        'cash',
        false,
        0,
        0,
        null,
      ],
    )
    return {
      clientId: clientRow.rows[0]?.id,
      startLocationId: locations.rows[0]?.id,
      endLocationId: locations.rows[1]?.id,
      transferId: transfer.rows[0]?.id,
    }
  })

  const own = await withTenant(tenantB, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Hotel Sunce', 'hotel') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Zračna luka Split', 'airport') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Hotel More', 'hotel') returning id`,
    )
    return {
      clientId: clientRow.rows[0]?.id,
      startLocationId: start.rows[0]?.id,
      endLocationId: end.rows[0]?.id,
    }
  })

  const row = (
    clientId: string | undefined,
    startLocationId: string | undefined,
    endLocationId: string | undefined,
  ) => [
    clientId,
    '2026-10-06T18:00:00.000Z',
    startLocationId,
    endLocationId,
    1,
    'Ana Anić',
    null,
    '10.00',
    'cash',
    false,
    0,
    0,
    null,
  ]

  await expect(withTenant(tenantB, client =>
    client.query(transferInsert, row(foreign.clientId, own.startLocationId, own.endLocationId)))).rejects.toMatchObject({ code: '23503' })

  await expect(withTenant(tenantB, client =>
    client.query(transferInsert, row(own.clientId, foreign.startLocationId, own.endLocationId)))).rejects.toMatchObject({ code: '23503' })

  await expect(withTenant(tenantB, client =>
    client.query(transferInsert, row(own.clientId, own.startLocationId, foreign.endLocationId)))).rejects.toMatchObject({ code: '23503' })

  await expect(withTenant(tenantB, client =>
    client.query(
      `insert into app.rides (transfer_id, state) values ($1, 'unassigned')`,
      [foreign.transferId],
    ))).rejects.toMatchObject({ code: '23503' })
})

it('refuses a Transfer that names another Tenant\'s vehicle class', async () => {
  const foreignClassId = await withTenant(tenantA, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `insert into app.vehicle_classes (name) values ('Estate ' || gen_random_uuid()::text) returning id`,
    )
    return inserted.rows[0]?.id
  })
  const own = await withTenant(tenantB, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Hotel Sunce Klasa', 'hotel') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Polazak Klasa', 'airport') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Dolazak Klasa', 'hotel') returning id`,
    )
    const ownClass = await client.query<{ id: string }>(
      `insert into app.vehicle_classes (name) values ('Limuzina ' || gen_random_uuid()::text) returning id`,
    )
    return {
      clientId: clientRow.rows[0]?.id,
      startLocationId: start.rows[0]?.id,
      endLocationId: end.rows[0]?.id,
      classId: ownClass.rows[0]?.id,
    }
  })

  const insert = `
    insert into app.transfers (
      client_id, pickup_at, start_location_id, end_location_id,
      passenger_count, guest_name, flight_number, price, payment,
      airport_mark, luggage_count, child_seat_count, note, vehicle_class_id, external_id
    ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, gen_random_uuid()::text)
  `
  const values = (classId: string | undefined) => [
    own.clientId,
    '2026-10-06T18:00:00.000Z',
    own.startLocationId,
    own.endLocationId,
    1,
    'Ana Anić',
    null,
    '10.00',
    'cash',
    false,
    0,
    0,
    null,
    classId,
  ]

  await expect(withTenant(tenantB, client =>
    client.query(insert, values(foreignClassId)))).rejects.toMatchObject({
    code: '23503',
    constraint: 'transfers_vehicle_class_fk',
  })
  await expect(withTenant(tenantB, client =>
    client.query(insert, values(own.classId)))).resolves.toMatchObject({ rowCount: 1 })
})

it('tenant B cannot read or write Tenant A landing time, and the ask lists only due Tenant ids', async () => {
  const landing = '2026-01-15T09:30:00.000Z'
  const seeded = await withTenant(tenantA, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Agencija Let', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind, iata) values ('Zracna luka Izmišljena', 'airport', 'ZZZ') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Hotel Let', 'hotel') returning id`,
    )
    const transfer = await client.query<{ id: string }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, flight_number, price, payment,
        airport_mark, luggage_count, child_seat_count, landing_at, external_id
      ) values ($1, now(), $2, $3, 1, 'Ana Anić', 'OU 384', 10, 'cash', true, 0, 0, $4, gen_random_uuid()::text)
      returning id`,
      [clientRow.rows[0]?.id, start.rows[0]?.id, end.rows[0]?.id, landing],
    )
    await client.query(
      `insert into app.rides (transfer_id, state) values ($1, 'unassigned')`,
      [transfer.rows[0]?.id],
    )
    return transfer.rows[0]?.id
  })

  await withTenant(tenantB, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Agencija Druga', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Hotel Druga', 'hotel') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Adresa Druga', 'address') returning id`,
    )
    await client.query(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, flight_number, price, payment,
        airport_mark, luggage_count, child_seat_count, external_id
      ) values ($1, now(), $2, $3, 1, 'Iva Druga', 'OU 392', 10, 'cash', false, 0, 0, gen_random_uuid()::text)`,
      [clientRow.rows[0]?.id, start.rows[0]?.id, end.rows[0]?.id],
    )
  })

  const hidden = await withTenant(tenantB, async (client) => {
    const selected = await client.query(
      'select landing_at from app.transfers where id = $1',
      [seeded],
    )
    const updated = await client.query(
      `update app.transfers set landing_at = '2026-02-01T00:00:00.000Z' where id = $1`,
      [seeded],
    )
    return { selected: selected.rows, updated: updated.rowCount }
  })
  expect(hidden.selected).toEqual([])
  expect(hidden.updated).toBe(0)

  const kept = await withTenant(tenantA, async (client) => {
    return client.query<{ landing_at: Date }>(
      'select landing_at from app.transfers where id = $1',
      [seeded],
    )
  })
  expect(kept.rows[0]?.landing_at.toISOString()).toBe(landing)

  const client = await pool.connect()
  try {
    const listed = await client.query<{ tenant_id: string }>(
      'select * from app.tenants_due_flight_landing(now())',
    )
    const ids = listed.rows.map(row => row.tenant_id)
    expect(ids).not.toContain(tenantA)
    expect(ids).not.toContain(tenantB)
    for (const row of listed.rows)
      expect(Object.keys(row)).toEqual(['tenant_id'])
  }
  finally {
    client.release()
  }

  await withTenant(tenantA, async (client) => {
    await client.query('update app.transfers set landing_at = null where id = $1', [seeded])
  })
  const clientAgain = await pool.connect()
  try {
    const listed = await clientAgain.query<{ tenant_id: string }>(
      'select tenant_id from app.tenants_due_flight_landing(now())',
    )
    expect(listed.rows.map(row => row.tenant_id)).toContain(tenantA)
    expect(listed.rows.map(row => row.tenant_id)).not.toContain(tenantB)
    expect(JSON.stringify(listed.rows)).not.toContain('OU 384')
    expect(JSON.stringify(listed.rows)).not.toContain('ZZZ')
    expect(JSON.stringify(listed.rows)).not.toContain('Ana')
  }
  finally {
    clientAgain.release()
  }

  await withTenant(tenantA, async (client) => {
    await client.query(
      'update app.transfers set flight_will_not_arrive = true, flight_will_not_arrive_handed = true where id = $1',
      [seeded],
    )
  })
  const handed = await pool.connect()
  try {
    const listed = await handed.query<{ tenant_id: string }>(
      'select tenant_id from app.tenants_due_flight_landing(now())',
    )
    expect(listed.rows.map(row => row.tenant_id)).not.toContain(tenantA)
  }
  finally {
    handed.release()
  }

  await withTenant(tenantA, async (client) => {
    await client.query(
      'update app.transfers set flight_will_not_arrive_handed = false where id = $1',
      [seeded],
    )
  })
  const waiting = await pool.connect()
  try {
    const listed = await waiting.query<{ tenant_id: string }>(
      'select tenant_id from app.tenants_due_flight_landing(now())',
    )
    expect(listed.rows.map(row => row.tenant_id)).toContain(tenantA)
  }
  finally {
    waiting.release()
  }
})

it('tenant B cannot read or write Tenant A expected arrival', async () => {
  const arrival = '2026-01-15T11:00:00.000Z'
  const seeded = await withTenant(tenantA, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Agencija Dolazak', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind, iata) values ('Zracna luka Dolazak', 'airport', 'ZAG') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Hotel Dolazak', 'hotel') returning id`,
    )
    const transfer = await client.query<{ id: string }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, flight_number, price, payment,
        airport_mark, luggage_count, child_seat_count, expected_arrival_at, expected_arrival_basis_at, external_id
      ) values ($1, now(), $2, $3, 1, 'Ana Dolazak', 'OU 384', 10, 'cash', true, 0, 0, $4, $4, gen_random_uuid()::text)
      returning id`,
      [clientRow.rows[0]?.id, start.rows[0]?.id, end.rows[0]?.id, arrival],
    )
    return transfer.rows[0]?.id
  })

  const hidden = await withTenant(tenantB, async (client) => {
    const selected = await client.query(
      'select expected_arrival_at from app.transfers where id = $1',
      [seeded],
    )
    const updated = await client.query(
      `update app.transfers set expected_arrival_at = '2026-02-01T00:00:00.000Z' where id = $1`,
      [seeded],
    )
    return { selected: selected.rows, updated: updated.rowCount }
  })
  expect(hidden.selected).toEqual([])
  expect(hidden.updated).toBe(0)

  const kept = await withTenant(tenantA, async (client) => {
    return client.query<{ expected_arrival_at: Date }>(
      'select expected_arrival_at from app.transfers where id = $1',
      [seeded],
    )
  })
  expect(kept.rows[0]?.expected_arrival_at.toISOString()).toBe(arrival)
})

// `data_changed_by <> ''` is unknown when the member is null, and a CHECK
// accepts unknown. A version that names a time and no member must still fail.
it('refuses a Transfer version that records a time and a null member', async () => {
  const seeded = await withTenant(tenantA, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Agencija Bez Autora', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Polazak Bez Autora', 'address') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Dolazak Bez Autora', 'hotel') returning id`,
    )
    const transfer = await client.query<{ id: string }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, price, payment, airport_mark,
        luggage_count, child_seat_count, external_id
      ) values ($1, '2026-10-06T10:00:00.000Z', $2, $3, 1, 'Ana Anić', 10, 'cash', false, 0, 0, gen_random_uuid()::text)
      returning id`,
      [clientRow.rows[0]?.id, start.rows[0]?.id, end.rows[0]?.id],
    )
    return {
      clientId: clientRow.rows[0]?.id,
      startId: start.rows[0]?.id,
      endId: end.rows[0]?.id,
      transferId: transfer.rows[0]?.id,
    }
  })

  await expect(withTenant(tenantA, client => client.query(
    `insert into app.transfers (
      client_id, pickup_at, start_location_id, end_location_id,
      passenger_count, guest_name, price, payment, airport_mark,
      luggage_count, child_seat_count, external_id,
      version, data_changed_at, data_changed_by
    ) values ($1, '2026-10-06T11:00:00.000Z', $2, $3, 1, 'Ana Anić', 10, 'cash', false, 0, 0, gen_random_uuid()::text, 1, now(), null)`,
    [seeded.clientId, seeded.startId, seeded.endId],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'transfers_data_change' })

  await expect(withTenant(tenantA, client => client.query(
    `update app.transfers
     set version = 1, data_changed_at = now(), data_changed_by = null
     where id = $1`,
    [seeded.transferId],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'transfers_data_change' })
})

it('links an extra vehicle inside the Tenant and refuses a self link, a price, a group count, and another Tenant', async () => {
  const columns = await ownerPool.query<{ column_name: string, is_nullable: string, column_default: string | null }>(
    `select column_name, is_nullable, column_default
     from information_schema.columns
     where table_schema = 'app' and table_name = 'transfers'
       and column_name in ('link', 'group_passenger_count')
     order by column_name`,
  )
  expect(columns.rows).toEqual([
    { column_name: 'group_passenger_count', is_nullable: 'YES', column_default: null },
    { column_name: 'link', is_nullable: 'YES', column_default: null },
  ])

  const app = await pool.connect()
  try {
    // DELETE is a table privilege. Postgres rejects it as a column privilege.
    const privileges = await app.query<{
      column_name: string
      can_select: boolean
      can_insert: boolean
      can_update: boolean
      can_delete: boolean
    }>(
      `select column_name,
              has_column_privilege(current_user, 'app.transfers', column_name, 'SELECT') as can_select,
              has_column_privilege(current_user, 'app.transfers', column_name, 'INSERT') as can_insert,
              has_column_privilege(current_user, 'app.transfers', column_name, 'UPDATE') as can_update,
              has_table_privilege(current_user, 'app.transfers', 'DELETE') as can_delete
       from (values ('link'), ('group_passenger_count'), ('passenger_count')) as columns(column_name)
       order by column_name`,
    )
    expect(privileges.rows).toEqual([
      { column_name: 'group_passenger_count', can_select: true, can_insert: true, can_update: true, can_delete: false },
      { column_name: 'link', can_select: true, can_insert: true, can_update: true, can_delete: false },
      { column_name: 'passenger_count', can_select: true, can_insert: true, can_update: true, can_delete: false },
    ])
  }
  finally {
    app.release()
  }

  const triggers = await ownerPool.query<{ tgname: string }>(
    `select t.tgname
     from pg_trigger t
     join pg_class c on c.oid = t.tgrelid
     join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'app' and c.relname = 'transfers' and not t.tgisinternal`,
  )
  expect(triggers.rows).toEqual([])

  const index = await ownerPool.query<{ indexdef: string }>(
    `select indexdef from pg_indexes where schemaname = 'app' and indexname = 'transfers_tenant_link'`,
  )
  expect(index.rows[0]?.indexdef).toContain('(tenant_id, link)')

  const foreignKey = await ownerPool.query<{ definition: string }>(
    `select pg_get_constraintdef(oid) as definition
     from pg_constraint
     where conname = 'transfers_link_fk'`,
  )
  expect(foreignKey.rows[0]?.definition).toContain('FOREIGN KEY (tenant_id, link)')
  expect(foreignKey.rows[0]?.definition).toContain('REFERENCES app.transfers(tenant_id, id)')

  const seeded = await withTenant(tenantA, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Agencija Grupa', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Polazak Grupa', 'address') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Dolazak Grupa', 'hotel') returning id`,
    )
    const main = await client.query<{ id: string }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, price, payment, airport_mark,
        luggage_count, child_seat_count, external_id
      ) values ($1, '2026-10-06T10:00:00.000Z', $2, $3, 2, 'Ana Anić', 42.50, 'cash', false, 0, 0, gen_random_uuid()::text)
      returning id`,
      [clientRow.rows[0]?.id, start.rows[0]?.id, end.rows[0]?.id],
    )
    const extra = await client.query<{ id: string }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, price, payment, airport_mark,
        luggage_count, child_seat_count, external_id
      ) values ($1, '2026-10-06T11:00:00.000Z', $2, $3, 1, 'Iva Ivić', 0, 'cash', false, 0, 0, gen_random_uuid()::text)
      returning id`,
      [clientRow.rows[0]?.id, start.rows[0]?.id, end.rows[0]?.id],
    )
    return {
      clientId: clientRow.rows[0]?.id,
      startId: start.rows[0]?.id,
      endId: end.rows[0]?.id,
      mainId: main.rows[0]?.id ?? '',
      extraId: extra.rows[0]?.id ?? '',
    }
  })
  const other = await withTenant(tenantB, async (client) => {
    const clientRow = await client.query<{ id: string }>(
      `insert into app.clients (name, kind) values ('Tuđa Agencija', 'agency') returning id`,
    )
    const start = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Tuđi Polazak', 'address') returning id`,
    )
    const end = await client.query<{ id: string }>(
      `insert into app.locations (name, kind) values ('Tuđi Dolazak', 'hotel') returning id`,
    )
    const transfer = await client.query<{ id: string }>(
      `insert into app.transfers (
        client_id, pickup_at, start_location_id, end_location_id,
        passenger_count, guest_name, price, payment, airport_mark,
        luggage_count, child_seat_count, external_id
      ) values ($1, '2026-10-06T12:00:00.000Z', $2, $3, 1, 'Marko Marić', 10, 'cash', false, 0, 0, gen_random_uuid()::text)
      returning id`,
      [clientRow.rows[0]?.id, start.rows[0]?.id, end.rows[0]?.id],
    )
    return transfer.rows[0]?.id ?? ''
  })

  await expect(withTenant(tenantA, client => client.query(
    `update app.transfers set link = id, price = 0 where id = $1`,
    [seeded.extraId],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'transfers_link' })

  await expect(withTenant(tenantA, client => client.query(
    `update app.transfers set link = $2 where id = $1`,
    [seeded.mainId, seeded.extraId],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'transfers_link' })

  await expect(withTenant(tenantA, client => client.query(
    `update app.transfers set link = $2, price = 0, group_passenger_count = 4 where id = $1`,
    [seeded.extraId, seeded.mainId],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'transfers_group_passenger_count' })

  await expect(withTenant(tenantA, client => client.query(
    `update app.transfers set link = $2 where id = $1`,
    [seeded.extraId, other],
  ))).rejects.toMatchObject({ code: '23503', constraint: 'transfers_link_fk' })

  const linked = await withTenant(tenantA, async (client) => {
    await client.query(
      `update app.transfers set link = $2, price = 0 where id = $1`,
      [seeded.extraId, seeded.mainId],
    )
    return client.query<{ link: string, price: string, group_passenger_count: number | null }>(
      `select link, price::text as price, group_passenger_count from app.transfers where id = $1`,
      [seeded.extraId],
    )
  })
  expect(linked.rows).toEqual([{ link: seeded.mainId, price: '0.00', group_passenger_count: null }])

  const hidden = await withTenant(tenantB, client => client.query(
    `select link from app.transfers where id = $1`,
    [seeded.extraId],
  ))
  expect(hidden.rows).toEqual([])

  await expect(withTenant(tenantA, client => client.query(
    `update app.transfers set group_passenger_count = 0 where id = $1`,
    [seeded.mainId],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'transfers_group_passenger_count' })
  await expect(withTenant(tenantA, client => client.query(
    `update app.transfers set group_passenger_count = 1001 where id = $1`,
    [seeded.mainId],
  ))).rejects.toMatchObject({ code: '23514', constraint: 'transfers_group_passenger_count' })

  const counted = await withTenant(tenantA, async (client) => {
    await client.query(`update app.transfers set group_passenger_count = 1000 where id = $1`, [seeded.mainId])
    await client.query(`update app.transfers set group_passenger_count = 1 where id = $1`, [seeded.mainId])
    return client.query<{ group_passenger_count: number }>(
      `select group_passenger_count from app.transfers where id = $1`,
      [seeded.mainId],
    )
  })
  expect(counted.rows).toEqual([{ group_passenger_count: 1 }])
})
