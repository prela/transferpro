import type { SQL } from 'drizzle-orm'
import type { JobQueue, QueuedJob, ScheduledJob, TenantTransaction } from '../../../core/index'
import type { FlightStatusPort } from './flight-landing'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { FLIGHT_ASK_EVERY_MINUTES } from '../../../../shared'
import { captureLogs } from '../../../core/testing'
import { FLIGHT_LANDING_ASK, FLIGHT_LANDING_TICK, registerFlightLanding } from './flight-landing-worker'

const tenantId = '11111111-1111-4111-8111-111111111111'
const askedAt = new Date('2026-10-11T10:00:00.000Z')

function fakeQueue() {
  const scheduled: Array<{ name: string, cron: string, data: unknown }> = []
  const published: Array<{ tenantId: string, name: string, data: unknown }> = []
  const events: string[] = []
  let onTick: ((job: ScheduledJob, publish: (tenantId: string, name: string, data: unknown) => Promise<void>) => Promise<void>) | undefined
  let onAsk: ((job: QueuedJob, scope: { transaction: TenantTransaction }) => Promise<void>) | undefined

  const queue: JobQueue = {
    async enqueue() {},
    async handleNext() {
      return null
    },
    async schedule(name, cron, data) {
      scheduled.push({ name, cron, data })
    },
    async workScheduled(_name, handle) {
      onTick = handle
    },
    async work(_name, handle) {
      onAsk = handle
    },
    async close() {},
  }

  return { queue, scheduled, published, events, tick, ask }

  async function tick() {
    const handle = onTick
    if (!handle)
      throw new Error('tick worker was not registered')
    await handle(
      { id: 'tick-1', name: FLIGHT_LANDING_TICK, data: {} },
      async (id, name, data) => {
        events.push('publish')
        published.push({ tenantId: id, name, data })
      },
    )
  }

  async function ask(transaction: TenantTransaction, at: Date = askedAt) {
    const handle = onAsk
    if (!handle)
      throw new Error('ask worker was not registered')
    await handle(
      {
        id: 'ask-1',
        name: FLIGHT_LANDING_ASK,
        tenantId,
        data: { askedAt: at.toISOString() },
      },
      { transaction },
    )
  }
}

function port(overrides: Partial<FlightStatusPort> & Pick<FlightStatusPort, 'fetch'>): FlightStatusPort {
  return {
    coveredAirports: ['XMP'],
    oneAddressPerDay: false,
    ...overrides,
  }
}

const dialect = new PgDialect()
const cycleAt = new Date('2026-10-11T12:00:00.000Z')
const sixHoursMs = 6 * 60 * 60 * 1000

interface StoredRide {
  rideId: string
  transferId: string
  state: 'accepted'
  pickupAt: Date
  flightNumber: string
  airportMark: boolean
  iata: string
  landingAt: Date | null
  expectedArrival: null
  expectedArrivalBasis: null
  willNotArrive: boolean
  willNotArriveHanded: boolean
  driverId: null
  timeZone: 'Europe/Zagreb'
}

function storedRide(overrides: Partial<StoredRide> & Pick<StoredRide, 'rideId' | 'transferId'>): StoredRide {
  return {
    state: 'accepted',
    pickupAt: new Date('2026-10-11T14:00:00.000Z'),
    flightNumber: 'ou 384',
    airportMark: true,
    iata: 'XMP',
    landingAt: null,
    expectedArrival: null,
    expectedArrivalBasis: null,
    willNotArrive: false,
    willNotArriveHanded: false,
    driverId: null,
    timeZone: 'Europe/Zagreb',
    ...overrides,
  }
}

/** The select and the landing write the ask actually runs. */
function rideTransaction(stored: StoredRide[]) {
  const transaction: TenantTransaction = {
    async execute(query: SQL) {
      const compiled = dialect.sqlToQuery(query)
      const text = compiled.sql
      if (text.includes('l.iata')) {
        return {
          rows: stored.map(row => ({ ...row })),
        }
      }
      if (text.includes('flight_will_not_arrive')) {
        const row = stored.find(item => item.transferId === compiled.params[1])
        if (row) {
          row.willNotArrive = true
          row.willNotArriveHanded = compiled.params[0] === true
        }
        return { rows: [] }
      }
      if (text.includes('landing_at is null')) {
        const row = stored.find(item => item.transferId === compiled.params[1])
        if (!row || row.landingAt !== null)
          return { rows: [] }
        const instant = compiled.params[0]
        row.landingAt = instant instanceof Date ? instant : new Date(String(instant))
        return { rows: [{ id: row.transferId }] }
      }
      return { rows: [] }
    },
  }
  return { transaction, stored }
}

function emptyTransaction(): TenantTransaction {
  return {
    async execute() {
      return { rows: [] }
    },
  }
}

describe('flight landing schedule', () => {
  it('asks every 15 minutes through the queue, one envelope job per Tenant', async () => {
    const seen: string[] = []
    const statusCalls: unknown[] = []
    const queries: string[] = []
    const { queue, scheduled, published, tick, ask } = fakeQueue()
    const logs = captureLogs()

    await registerFlightLanding(queue, {
      log: logs.logger,
      status: port({
        coveredAirports: [],
        async fetch(query) {
          statusCalls.push(query)
          return []
        },
      }),
      notices: {
        async notifyArrivalMoved() {},
        async notifyFlightWillNotArrive() {},
      },
      now: () => askedAt,
      async listTenantIds() {
        return [tenantId]
      },
    })

    expect(scheduled).toEqual([{
      name: FLIGHT_LANDING_TICK,
      cron: `*/${FLIGHT_ASK_EVERY_MINUTES} * * * *`,
      data: {},
    }])
    expect(FLIGHT_ASK_EVERY_MINUTES).toBe(15)

    await tick()
    expect(published).toEqual([{
      tenantId,
      name: FLIGHT_LANDING_ASK,
      data: { askedAt: askedAt.toISOString() },
    }])
    expect(JSON.stringify(published)).not.toMatch(/OU|DBV|guest/i)

    const transaction: TenantTransaction = {
      async execute(query: { queryChunks?: unknown[] }) {
        queries.push(JSON.stringify(query))
        seen.push('session-already-open')
        return { rows: [] }
      },
    }
    await ask(transaction)
    expect(seen).toEqual(['session-already-open'])
    expect(statusCalls).toEqual([])
    expect(queries.some(query => query.includes('set_config'))).toBe(false)
  })

  it('does not fetch when no Tenant is due', async () => {
    const calls: unknown[] = []
    const { queue, published, tick } = fakeQueue()
    await registerFlightLanding(queue, {
      log: captureLogs().logger,
      status: port({
        async fetch(query) {
          calls.push(query)
          return []
        },
      }),
      notices: {
        async notifyArrivalMoved() {},
        async notifyFlightWillNotArrive() {},
      },
      now: () => askedAt,
      async listTenantIds() {
        return []
      },
    })
    await tick()
    expect(calls).toEqual([])
    expect(published).toEqual([])
  })

  it('fetches once for several Tenants, before the jobs, and the jobs do not fetch again', async () => {
    const calls: unknown[] = []
    const { queue, published, events, tick, ask } = fakeQueue()
    const other = '22222222-2222-4222-8222-222222222222'
    await registerFlightLanding(queue, {
      log: captureLogs().logger,
      status: port({
        coveredAirports: ['XMP', 'XMQ'],
        async fetch(query) {
          events.push('fetch')
          calls.push(query)
          return []
        },
      }),
      notices: {
        async notifyArrivalMoved() {},
        async notifyFlightWillNotArrive() {},
      },
      now: () => askedAt,
      async listTenantIds() {
        return [tenantId, other]
      },
    })
    await tick()
    expect(events).toEqual(['fetch', 'fetch', 'publish', 'publish'])
    expect(calls).toEqual([{ airport: 'XMP' }, { airport: 'XMQ' }])
    expect(published.map(entry => entry.tenantId)).toEqual([tenantId, other])
    await ask(emptyTransaction())
    await ask(emptyTransaction())
    expect(calls).toEqual([{ airport: 'XMP' }, { airport: 'XMQ' }])
  })

  it('asks yesterday, today, and tomorrow in Europe/Zagreb and never a fourth day', async () => {
    // 22:30 UTC is 00:30 the next day in Zagreb (CEST). UTC's three days would be the 10th, 11th, and 12th.
    const zagrebMidnight = new Date('2026-10-11T22:30:00.000Z')
    const calls: unknown[] = []
    const { queue, tick } = fakeQueue()
    await registerFlightLanding(queue, {
      log: captureLogs().logger,
      status: port({
        oneAddressPerDay: true,
        async fetch(query) {
          calls.push(query)
          return []
        },
      }),
      notices: {
        async notifyArrivalMoved() {},
        async notifyFlightWillNotArrive() {},
      },
      now: () => zagrebMidnight,
      async listTenantIds() {
        return [tenantId]
      },
    })
    await tick()
    expect(calls).toEqual([
      { airport: 'XMP', day: '2026-10-11' },
      { airport: 'XMP', day: '2026-10-12' },
      { airport: 'XMP', day: '2026-10-13' },
    ])
  })

  it('keeps two cycles and writes status-missing once, with no write and no notice', async () => {
    const instants = [
      new Date('2026-10-11T10:00:00.000Z'),
      new Date('2026-10-11T10:15:00.000Z'),
      new Date('2026-10-11T10:30:00.000Z'),
    ]
    let step = 0
    const logs = captureLogs()
    const { queue, tick, ask } = fakeQueue()
    await registerFlightLanding(queue, {
      log: logs.logger,
      status: port({
        async fetch() {
          return []
        },
      }),
      notices: {
        async notifyArrivalMoved() {
          throw new Error('told')
        },
        async notifyFlightWillNotArrive() {
          throw new Error('told')
        },
      },
      now: () => instants[step] ?? instants[2]!,
      async listTenantIds() {
        return [tenantId]
      },
    })
    await tick()
    step = 1
    await tick()
    step = 2
    await tick()
    const refusing: TenantTransaction = {
      async execute() {
        throw new Error('stored')
      },
    }
    await ask(refusing, instants[0])
    expect(logs.lines().filter(line => line.outcome === 'status-missing')).toHaveLength(1)
    expect(JSON.stringify(logs.lines())).not.toMatch(/OU\d|XMP|http/i)
    // The later two cycles are still in memory, so these jobs are not status-missing.
    await ask(emptyTransaction(), instants[1])
    await ask(emptyTransaction(), instants[2])
    expect(logs.lines().filter(line => line.outcome === 'status-missing')).toHaveLength(1)
  })

  it('a cycle followed by its job stores the covered landing, and skips an uncovered code and a pickup more than 6 hours past', async () => {
    const coveredRide = 'e1e1e1e1-1111-4111-8111-111111111111'
    const coveredTransfer = 'd1d1d1d1-1111-4111-8111-111111111111'
    const uncoveredRide = 'e2e2e2e2-2222-4222-8222-222222222222'
    const uncoveredTransfer = 'd2d2d2d2-2222-4222-8222-222222222222'
    const pastRide = 'e3e3e3e3-3333-4333-8333-333333333333'
    const pastTransfer = 'd3d3d3d3-3333-4333-8333-333333333333'
    const exactRide = 'e4e4e4e4-4444-4444-8444-444444444444'
    const exactTransfer = 'd4d4d4d4-4444-4444-8444-444444444444'
    const exactPickup = new Date(cycleAt.getTime() - sixHoursMs)
    const pastPickup = new Date(cycleAt.getTime() - sixHoursMs - 1)
    const landedCovered = '2026-10-11T11:30:00.000Z'
    const { transaction, stored } = rideTransaction([
      storedRide({ rideId: coveredRide, transferId: coveredTransfer }),
      storedRide({
        rideId: uncoveredRide,
        transferId: uncoveredTransfer,
        iata: 'XMQ',
      }),
      storedRide({
        rideId: pastRide,
        transferId: pastTransfer,
        flightNumber: 'OU 200',
        pickupAt: pastPickup,
      }),
      storedRide({
        rideId: exactRide,
        transferId: exactTransfer,
        flightNumber: 'OU 100',
        pickupAt: exactPickup,
      }),
    ])
    const calls: unknown[] = []
    const logs = captureLogs()
    const { queue, tick, ask } = fakeQueue()
    await registerFlightLanding(queue, {
      log: logs.logger,
      status: port({
        async fetch(query) {
          calls.push(query)
          return [
            {
              arrivalAirport: 'XMP',
              status: 'landed',
              expectedArrival: null,
              landedAt: landedCovered,
              designators: ['OU384'],
            },
            {
              arrivalAirport: 'XMP',
              status: 'landed',
              expectedArrival: null,
              landedAt: exactPickup.toISOString(),
              designators: ['OU100'],
            },
            {
              arrivalAirport: 'XMP',
              status: 'landed',
              expectedArrival: null,
              landedAt: pastPickup.toISOString(),
              designators: ['OU200'],
            },
          ]
        },
      }),
      notices: {
        async notifyArrivalMoved() {
          throw new Error('told')
        },
        async notifyFlightWillNotArrive() {
          throw new Error('told')
        },
      },
      now: () => cycleAt,
      async listTenantIds() {
        return [tenantId]
      },
    })
    await tick()
    expect(calls).toEqual([{ airport: 'XMP' }])
    await ask(transaction, cycleAt)
    expect(calls).toEqual([{ airport: 'XMP' }])
    expect(stored.find(row => row.transferId === coveredTransfer)?.landingAt?.toISOString()).toBe(landedCovered)
    expect(stored.find(row => row.transferId === exactTransfer)?.landingAt?.toISOString()).toBe(exactPickup.toISOString())
    expect(stored.find(row => row.transferId === uncoveredTransfer)?.landingAt).toBeNull()
    expect(stored.find(row => row.transferId === uncoveredTransfer)?.willNotArrive).toBe(false)
    expect(stored.find(row => row.transferId === pastTransfer)?.landingAt).toBeNull()
    const storedLines = logs.lines().filter(line => line.outcome === 'landing-stored')
    expect(storedLines).toHaveLength(2)
    expect(storedLines).toEqual(expect.arrayContaining([
      expect.objectContaining({
        transferId: coveredTransfer,
        landingAt: landedCovered,
        cycleAt: cycleAt.toISOString(),
      }),
      expect.objectContaining({
        transferId: exactTransfer,
        landingAt: exactPickup.toISOString(),
        cycleAt: cycleAt.toISOString(),
      }),
    ]))
    const text = JSON.stringify(logs.lines())
    expect(text).not.toMatch(/OU ?\d|XMP|XMQ|http|guest/i)
    expect(text).not.toContain('status-missing')
  })

  it('treats a fetch past 10 seconds as unreadable and stores nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const logs = captureLogs()
    const { transaction, stored } = rideTransaction([
      storedRide({
        rideId: 'e5e5e5e5-5555-4555-8555-555555555555',
        transferId: 'd5d5d5d5-5555-4555-8555-555555555555',
      }),
    ])
    const { queue, published, tick, ask } = fakeQueue()
    try {
      await registerFlightLanding(queue, {
        log: logs.logger,
        status: port({
          fetch() {
            return new Promise(() => {})
          },
        }),
        notices: {
          async notifyArrivalMoved() {
            throw new Error('told')
          },
          async notifyFlightWillNotArrive() {
            throw new Error('told')
          },
        },
        now: () => askedAt,
        async listTenantIds() {
          return [tenantId]
        },
      })
      const pending = tick()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(9_999)
      expect(published).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      await pending
      expect(published).toHaveLength(1)
      await ask(transaction)
      expect(stored[0]?.landingAt).toBeNull()
      expect(stored[0]?.willNotArrive).toBe(false)
      expect(logs.lines().some(line => line.outcome === 'status-unreadable')).toBe(true)
      expect(logs.lines().some(line => line.outcome === 'status-missing')).toBe(false)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('shares one 10 second budget across the days and aborts the request still running', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const signals: AbortSignal[] = []
    let calls = 0
    const logs = captureLogs()
    const { transaction, stored } = rideTransaction([
      storedRide({
        rideId: 'e6e6e6e6-6666-4666-8666-666666666666',
        transferId: 'd6d6d6d6-6666-4666-8666-666666666666',
      }),
    ])
    const { queue, tick, ask } = fakeQueue()
    try {
      await registerFlightLanding(queue, {
        log: logs.logger,
        status: port({
          oneAddressPerDay: true,
          fetch(_query, signal) {
            calls += 1
            if (signal)
              signals.push(signal)
            if (calls === 1) {
              return new Promise((resolve) => {
                setTimeout(resolve, 6_000, [])
              })
            }
            return new Promise(() => {})
          },
        }),
        notices: {
          async notifyArrivalMoved() {
            throw new Error('told')
          },
          async notifyFlightWillNotArrive() {
            throw new Error('told')
          },
        },
        now: () => askedAt,
        async listTenantIds() {
          return [tenantId]
        },
      })
      const pending = tick()
      await vi.advanceTimersByTimeAsync(6_000)
      expect(calls).toBe(2)
      await vi.advanceTimersByTimeAsync(4_000)
      await pending
      expect(calls).toBe(2)
      expect(signals[1]?.aborted).toBe(true)
      await ask(transaction)
      expect(stored[0]?.landingAt).toBeNull()
      expect(logs.lines().some(line => line.outcome === 'status-unreadable')).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })
})
