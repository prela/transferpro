import type { ActiveFleet, CapacityPorts, OccupationPort, UnavailabilityPorts } from '..'
import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as capacity from '..'
import {
  capacityPorts,
  changeUnavailability,
  correctionMovesWindow,
  freePartners,
  judgePartnerCapacity,
  judgeRideCapacity,
  listUnavailabilityDuring,
  listUnavailabilityOf,
  lockTenantCapacity,
  readBoardFullyBooked,
  readBoardOccupation,
  readBoardUnavailability,
  readFullyBooked,
  recordUnavailability,
  removeUnavailability,
  tenantActivePartnerIds,
  tenantCapacityMinutes,
  tenantFleet,
  unavailabilityPorts,
} from '..'
import { TenantAccessError } from '../../tenancy'

const driverId = 'a1a1a1a1-1111-4111-8111-111111111111'
const vehicleId = 'b1b1b1b1-1111-4111-8111-111111111111'
const partnerId = 'c1c1c1c1-1111-4111-8111-111111111111'
const rideId = 'd1d1d1d1-1111-4111-8111-111111111111'
const windowId = 'e1e1e1e1-1111-4111-8111-111111111111'
const pickupAt = new Date('2026-06-01T10:00:00.000Z')
const landingAt = new Date('2026-06-01T10:20:00.000Z')
const later = new Date('2026-06-01T12:00:00.000Z')

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * Verdicts, the fleet, the minutes, and the window commands are office
 * data. `driver` is outside that allow-list. `billing` is not a Tenant
 * role. The retention job has no actor and is not in this table.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'capacityPorts',
    refused: ['driver', 'billing'],
    call: async (transaction, actor) => capacityPorts(transaction, actor, probingOccupation(transaction)),
  },
  {
    name: 'changeUnavailability',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => changeUnavailability(probingUnavailability(transaction), actor, {
      windowId,
      startsAt: pickupAt.toISOString(),
      endsAt: later.toISOString(),
    }),
  },
  {
    name: 'correctionMovesWindow',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => correctionMovesWindow(probingCapacity(transaction).minutes, actor, {
      pickupAt,
      landingAt,
    }, { pickupAt, landingAt: null }),
  },
  {
    name: 'freePartners',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => freePartners(probingCapacity(transaction).windows, probingFleet(transaction).partnerIds, actor, {
      from: pickupAt,
      to: later,
    }),
  },
  {
    name: 'judgePartnerCapacity',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => judgePartnerCapacity(probingCapacity(transaction), actor, {
      rideId,
      partnerId,
      pickupAt,
      landingAt: null,
    }, probingFleet(transaction)),
  },
  {
    name: 'judgeRideCapacity',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => judgeRideCapacity(probingCapacity(transaction), actor, {
      rideId,
      driverId,
      vehicleId,
      pickupAt,
      landingAt: null,
    }, probingFleet(transaction)),
  },
  {
    name: 'listUnavailabilityDuring',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => listUnavailabilityDuring(probingUnavailability(transaction), actor, {
      from: pickupAt,
      to: later,
    }),
  },
  {
    name: 'listUnavailabilityOf',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => listUnavailabilityOf(probingUnavailability(transaction), actor, {
      kind: 'driver',
      id: driverId,
    }),
  },
  {
    name: 'lockTenantCapacity',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => lockTenantCapacity(transaction, actor),
  },
  {
    name: 'readBoardFullyBooked',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readBoardFullyBooked(probingCapacity(transaction), probingFleet(transaction), actor, {
      rides: [{ rideId, pickupAt, landingAt: null }],
      durationMinutes: 60,
    }),
  },
  {
    name: 'readBoardOccupation',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readBoardOccupation(probingOccupation(transaction), actor, {
      day: '2026-06-01',
      timeZone: 'UTC',
      startHour: 0,
      rides: [{ driverId, vehicleId, pickupAt, landingAt: null }],
    }),
  },
  {
    name: 'readBoardUnavailability',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readBoardUnavailability(probingCapacity(transaction).windows, actor, {
      rides: [{ rideId, driverId, vehicleId, partnerId: null, pickupAt, landingAt: null }],
      durationMinutes: 60,
    }),
  },
  {
    name: 'readFullyBooked',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => readFullyBooked(probingCapacity(transaction), probingFleet(transaction), actor, {
      rideId,
      pickupAt,
      landingAt: null,
      durationMinutes: 60,
    }),
  },
  {
    name: 'recordUnavailability',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => recordUnavailability(probingUnavailability(transaction), actor, {
      resource: { kind: 'driver', id: driverId },
      startsAt: pickupAt.toISOString(),
      endsAt: later.toISOString(),
    }),
  },
  {
    name: 'removeUnavailability',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => removeUnavailability(probingUnavailability(transaction), actor, windowId),
  },
  {
    name: 'tenantActivePartnerIds',
    refused: ['driver', 'billing'],
    call: async (transaction, actor) => tenantActivePartnerIds(transaction, actor),
  },
  {
    name: 'tenantCapacityMinutes',
    refused: ['driver', 'billing'],
    call: async (transaction, actor) => tenantCapacityMinutes(transaction, actor),
  },
  {
    name: 'tenantFleet',
    refused: ['driver', 'billing'],
    call: async (transaction, actor) => tenantFleet(transaction, actor),
  },
  {
    name: 'unavailabilityPorts',
    refused: ['driver', 'billing'],
    call: async (transaction, actor) => unavailabilityPorts(transaction, actor, probingOccupation(transaction), async () => {}),
  },
]

/**
 * Everything else on the public entry. The retention job has no actor.
 * A new export fails this test until it is classified, and a transaction
 * reader joins `readers`.
 */
const notTransactionReaders = [
  'FullyBookedError',
  'RideOverlapError',
  'RideUnavailableError',
  'UnavailabilityArchivedError',
  'UnavailabilityNotFoundError',
  'startUnavailabilityRetention',
]

function quietTransaction(): { transaction: TenantTransaction, queries: () => number } {
  let queries = 0
  const transaction = {
    execute() {
      queries += 1
      throw new Error('queried')
    },
  } as unknown as TenantTransaction
  return { transaction, queries: () => queries }
}

/** A port method that would query. A refusal must throw before this runs. */
function hit(transaction: TenantTransaction) {
  return async () => {
    await transaction.execute(undefined as never)
    throw new Error('queried')
  }
}

function probingOccupation(transaction: TenantTransaction): OccupationPort {
  const query = hit(transaction)
  return { ridesOf: query, ridesDuring: query } as OccupationPort
}

function probingCapacity(transaction: TenantTransaction): CapacityPorts {
  return {
    occupation: probingOccupation(transaction),
    minutes: hit(transaction),
    windows: hit(transaction),
  }
}

function probingFleet(transaction: TenantTransaction): ActiveFleet {
  const query = hit(transaction)
  return { driverIds: query, vehicleIds: query, partnerIds: query }
}

function probingUnavailability(transaction: TenantTransaction): UnavailabilityPorts {
  const query = hit(transaction)
  return {
    ...probingCapacity(transaction),
    presence: query,
    lock: query,
    audit: query,
    store: {
      insert: query,
      lockLive: query,
      update: query,
      markRemoved: query,
      liveOf: query,
      liveDuring: query,
    },
  } as UnavailabilityPorts
}

const cases = readers.flatMap(reader =>
  reader.refused.map(role => ({ name: reader.name, role, call: reader.call })),
)

it.each(cases)('$name refuses $role before any query', async ({ call, role }) => {
  const db = quietTransaction()
  const error = await call(db.transaction, { role }).then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})

it('the refusal table names every exported capacity reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(capacity).sort())
})
