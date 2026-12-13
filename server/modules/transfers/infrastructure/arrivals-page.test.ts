import type { Logger } from '../../../core/index'
import { describe, expect, it, vi } from 'vitest'
import { FLIGHT_ASK_EVERY_MINUTES, parseFlightArrivals } from '../../../../shared'
import { captureLogs } from '../../../core/testing'
import { createArrivalsPageStatus } from './arrivals-page'

const airport = 'XMP'
const pageUrl = 'https://board.example/arrivals'
const fetchedAt = '2026-06-15T12:00:00.000Z'
const pauseFloorMs = FLIGHT_ASK_EVERY_MINUTES * 4 * 60 * 1000
const pauseCapMs = 2 * 60 * 60 * 1000

function item(fields: Record<string, unknown>): string {
  return JSON.stringify(fields).replaceAll('"', '&quot;')
}

function row(fields: Record<string, unknown>, status: string): string {
  return `<div class="flight-row" data-item="${item(fields)}"><div class="flight-status">${status}</div></div>`
}

function page(rows: string): string {
  return `<div class="flight-row heading"></div>${rows}`
}

function htmlResponse(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  })
}

function create(pageFetch: typeof fetch, options?: {
  now?: () => Date
  log?: Logger
  capture?: (error: unknown) => void
}) {
  return createArrivalsPageStatus({
    airport,
    pageUrl,
    fetch: pageFetch,
    now: options?.now ?? (() => new Date(fetchedAt)),
    log: options?.log ?? captureLogs().logger,
    capture: options?.capture ?? (() => {}),
  })
}

describe('arrivals page', () => {
  it('reads a landed row only when the word says so and the row has its own time', async () => {
    const calls: string[] = []
    const status = create(async (input, init) => {
      calls.push(String(input))
      const headers = new Headers(init?.headers)
      expect(headers.get('user-agent')).toBe('TransferPro/arrivals-page')
      expect(init?.redirect).toBe('manual')
      expect(init?.credentials).toBe('omit')
      return htmlResponse(page([
        row({
          FlgtCode: 'XM384',
          SchDateTime: '2026-06-15T14:00:00',
          EstDateTime: '2026-06-15T14:20:00',
          ActDateTime: '2026-06-15T14:25:00',
        }, 'Sletio'),
        row({
          FlgtCode: 'XM100',
          SchDateTime: '2026-01-15T14:20:00',
          ActDateTime: '2026-01-15T14:20:00',
        }, 'Landed'),
      ].join('')))
    })
    const arrivals = await status.fetch({ airport, day: '2026-06-15' })
    expect(calls).toEqual(['https://board.example/arrivals?date=15.06.2026.'])
    expect(arrivals).toEqual([
      {
        arrivalAirport: 'XMP',
        status: 'landed',
        expectedArrival: '2026-06-15T12:20:00.000Z',
        landedAt: '2026-06-15T12:25:00.000Z',
        designators: ['XM384'],
      },
      {
        arrivalAirport: 'XMP',
        status: 'landed',
        expectedArrival: '2026-01-15T13:20:00.000Z',
        landedAt: '2026-01-15T13:20:00.000Z',
        designators: ['XM100'],
      },
    ])
    // The cycle accepts only this shape. A time string it rejects would make a good page unreadable.
    expect(parseFlightArrivals(arrivals)).toHaveLength(2)
  })

  it('writes nothing for landed with no time and does not infer landed from an actual time', async () => {
    const capture = vi.fn()
    const status = create(async () => htmlResponse(page([
      row({ FlgtCode: 'XM384', SchDateTime: '2026-06-15T14:00:00', EstDateTime: '2026-06-15T14:05:00' }, 'Sletio'),
      row({
        FlgtCode: 'XM100',
        SchDateTime: '2026-06-15T16:00:00',
        EstDateTime: '2026-06-15T16:10:00',
        ActDateTime: '2026-06-15T16:12:00',
      }, 'Hold'),
    ].join(''))), { capture })
    const arrivals = await status.fetch({ airport, day: '2026-06-15' })
    expect(arrivals).toEqual([
      {
        arrivalAirport: 'XMP',
        status: 'expected',
        expectedArrival: '2026-06-15T14:10:00.000Z',
        landedAt: null,
        designators: ['XM100'],
      },
    ])
    expect(capture).not.toHaveBeenCalled()
  })

  it('uses the estimate for every status, and the scheduled time when the row shows no estimate', async () => {
    const status = create(async () => htmlResponse(page([
      row({
        FlgtCode: 'XM1',
        SchDateTime: '2026-06-15T14:00:00',
        EstDateTime: '2026-06-15T15:00:00',
      }, 'Otkazan'),
      row({
        FlgtCode: 'XM2',
        SchDateTime: '2026-06-15T18:00:00',
      }, 'Preusmjeren'),
      row({
        FlgtCode: 'XM3',
        SchDateTime: '2026-06-15T19:00:00',
        EstDateTime: '2026-06-15T19:30:00',
      }, 'Hold'),
      row({
        FlgtCode: 'XM4',
        SchTimeCro: '20:00',
      }, 'Cancelled'),
    ].join(''))))
    const arrivals = await status.fetch({ airport, day: '2026-06-15' })
    expect(arrivals).toEqual([
      {
        arrivalAirport: 'XMP',
        status: 'cancelled',
        expectedArrival: '2026-06-15T13:00:00.000Z',
        landedAt: null,
        designators: ['XM1'],
      },
      {
        arrivalAirport: 'XMP',
        status: 'diverted',
        expectedArrival: '2026-06-15T16:00:00.000Z',
        landedAt: null,
        designators: ['XM2'],
      },
      {
        arrivalAirport: 'XMP',
        status: 'expected',
        expectedArrival: '2026-06-15T17:30:00.000Z',
        landedAt: null,
        designators: ['XM3'],
      },
      {
        arrivalAirport: 'XMP',
        status: 'cancelled',
        expectedArrival: '2026-06-15T18:00:00.000Z',
        landedAt: null,
        designators: ['XM4'],
      },
    ])
  })

  it('answers any normalised designator on the row and does not add a code the row did not list', async () => {
    const status = create(async () => htmlResponse(page(row({
      FlgtCode: 'xm 384',
      FlightCodeShare: 'ZZ200, zz 200, not-a-code',
      SchDateTime: '2026-06-15T14:00:00',
    }, 'Hold'))))
    const arrivals = await status.fetch({ airport, day: '2026-06-15' })
    expect(arrivals).toEqual([
      expect.objectContaining({
        designators: ['XM384', 'ZZ200'],
      }),
    ])
  })

  it('places a clock with no date on the nearest day, and keeps a time exactly 12 hours away', async () => {
    const status = create(async () => htmlResponse(page([
      row({ FlgtCode: 'XM1', SchTimeCro: '14:30' }, 'Hold'),
      row({ FlgtCode: 'XM2', SchTimeCro: '02:00' }, 'Hold'),
    ].join(''))))
    const arrivals = await status.fetch({ airport })
    expect(arrivals).toEqual([
      expect.objectContaining({
        designators: ['XM1'],
        expectedArrival: '2026-06-15T12:30:00.000Z',
      }),
      expect.objectContaining({
        designators: ['XM2'],
        expectedArrival: '2026-06-15T00:00:00.000Z',
      }),
    ])
  })

  it('logs an unknown word once per word and treats it as expected', async () => {
    const logs = captureLogs()
    const status = create(async () => htmlResponse(page([
      row({ FlgtCode: 'XM1', SchDateTime: '2026-06-15T14:00:00' }, 'Hold'),
      row({ FlgtCode: 'XM2', SchDateTime: '2026-06-15T15:00:00' }, 'Hold'),
      row({ FlgtCode: 'XM3', SchDateTime: '2026-06-15T16:00:00' }, 'Wait'),
      row({
        FlgtCode: 'XM4',
        SchDateTime: '2026-06-15T17:00:00',
        ActDateTime: '2026-06-15T17:05:00',
      }, 'Sletio'),
    ].join(''))), { log: logs.logger })
    const first = await status.fetch({ airport, day: '2026-06-15' })
    await status.fetch({ airport, day: '2026-06-14' })
    expect(first).toEqual(expect.arrayContaining([
      expect.objectContaining({ designators: ['XM1'], status: 'expected' }),
      expect.objectContaining({
        designators: ['XM4'],
        status: 'landed',
        landedAt: '2026-06-15T15:05:00.000Z',
      }),
    ]))
    const words = logs.lines().filter(line => line.outcome === 'status-word')
    expect(words.map(line => line.word)).toEqual(['Hold', 'Wait'])
    const text = JSON.stringify(words)
    expect(text).not.toContain('XM1')
    expect(text).not.toContain('XMP')
    expect(text).not.toContain('board.example')
  })

  it('treats a page with no board as unreadable and the event names no address, code, or flight', async () => {
    const capture = vi.fn()
    const status = create(async () => htmlResponse('<html><body><p>Nothing here</p></body></html>'), { capture })
    await expect(status.fetch({ airport, day: '2026-06-15' })).resolves.toBeNull()
    expect(capture).toHaveBeenCalledTimes(1)
    const text = String(capture.mock.calls[0]?.[0])
    expect(text).toContain('Arrivals page is unreadable')
    expect(text).not.toContain('board.example')
    expect(text).not.toContain('XMP')
    expect(text).not.toContain('XM')
  })

  it('treats an empty board as an empty day', async () => {
    const capture = vi.fn()
    const status = create(async () => htmlResponse(page('')), { capture })
    await expect(status.fetch({ airport, day: '2026-06-15' })).resolves.toEqual([])
    expect(capture).not.toHaveBeenCalled()
  })

  it('pauses for four cycles after a 403 and sends no second event while paused', async () => {
    let instant = new Date(fetchedAt).getTime()
    let calls = 0
    const capture = vi.fn()
    const status = create(async () => {
      calls += 1
      return htmlResponse('', 403)
    }, { now: () => new Date(instant), capture })
    await expect(status.fetch({ airport, day: '2026-06-15' })).resolves.toBeNull()
    expect(capture).toHaveBeenCalledTimes(1)
    await status.fetch({ airport, day: '2026-06-15' })
    // The fourth ask is one hour later, and it still sends nothing.
    instant += pauseFloorMs
    await status.fetch({ airport, day: '2026-06-15' })
    expect(calls).toBe(1)
    expect(capture).toHaveBeenCalledTimes(1)
    instant += 1
    await status.fetch({ airport, day: '2026-06-15' })
    expect(calls).toBe(2)
  })

  it('caps Retry-After at 2 hours after a 429', async () => {
    let instant = new Date(fetchedAt).getTime()
    let calls = 0
    const status = create(async () => {
      calls += 1
      return htmlResponse('', 429, { 'retry-after': '10800' })
    }, { now: () => new Date(instant) })
    await status.fetch({ airport, day: '2026-06-15' })
    instant += pauseCapMs - 1
    await status.fetch({ airport, day: '2026-06-15' })
    expect(calls).toBe(1)
    instant += 1
    await status.fetch({ airport, day: '2026-06-15' })
    expect(calls).toBe(2)
  })

  it('pauses after a challenge page and does not pause after another HTTP error', async () => {
    let calls = 0
    const challenge = create(async () => {
      calls += 1
      return htmlResponse('<html><title>Just a moment</title></html>')
    })
    await expect(challenge.fetch({ airport, day: '2026-06-15' })).resolves.toBeNull()
    await challenge.fetch({ airport, day: '2026-06-15' })
    expect(calls).toBe(1)

    let otherCalls = 0
    const other = create(async () => {
      otherCalls += 1
      return htmlResponse('', 500)
    })
    await expect(other.fetch({ airport, day: '2026-06-15' })).resolves.toBeNull()
    await other.fetch({ airport, day: '2026-06-15' })
    expect(otherCalls).toBe(2)
  })

  it('aborts a request that is still running at 10 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let signal: AbortSignal | undefined
    const capture = vi.fn()
    const status = create((_input, init) => {
      signal = init?.signal ?? undefined
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        })
      })
    }, { capture })
    try {
      const pending = status.fetch({ airport, day: '2026-06-15' })
      await vi.advanceTimersByTimeAsync(9_999)
      expect(signal?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await expect(pending).resolves.toBeNull()
      expect(signal?.aborted).toBe(true)
      expect(capture).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('aborts the later request when the 10 second budget for the whole read runs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const signals: AbortSignal[] = []
    let calls = 0
    const status = create((_input, init) => {
      const signal = init?.signal
      if (signal)
        signals.push(signal)
      calls += 1
      if (calls === 1) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve(new Response(null, {
              status: 302,
              headers: { location: 'https://board.example/next' },
            }))
          }, 6_000)
          signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          })
        })
      }
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'))
        })
      })
    })
    try {
      const pending = status.fetch({ airport, day: '2026-06-15' })
      await vi.advanceTimersByTimeAsync(6_000)
      expect(calls).toBe(2)
      await vi.advanceTimersByTimeAsync(3_999)
      expect(signals[1]?.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await expect(pending).resolves.toBeNull()
      expect(signals[1]?.aborted).toBe(true)
      expect(calls).toBe(2)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('follows at most three https redirects and stops at a non-https redirect', async () => {
    let followed = 0
    const ok = create(async (input) => {
      followed += 1
      const url = String(input)
      if (url.endsWith('/3'))
        return htmlResponse(page(row({ FlgtCode: 'XM384', SchDateTime: '2026-06-15T14:00:00' }, 'Hold')))
      const next = followed === 1 ? '/1' : `/${followed}`
      return new Response(null, { status: 302, headers: { location: next } })
    })
    const arrivals = await ok.fetch({ airport, day: '2026-06-15' })
    expect(arrivals).toEqual([expect.objectContaining({ designators: ['XM384'] })])
    expect(followed).toBe(4)

    let blocked = 0
    const insecure = create(async () => {
      blocked += 1
      return new Response(null, { status: 302, headers: { location: 'http://board.example/plain' } })
    })
    await expect(insecure.fetch({ airport, day: '2026-06-15' })).resolves.toBeNull()
    expect(blocked).toBe(1)

    let extra = 0
    const tooMany = create(async () => {
      extra += 1
      return new Response(null, { status: 302, headers: { location: `/hop-${extra}` } })
    })
    await expect(tooMany.fetch({ airport, day: '2026-06-15' })).resolves.toBeNull()
    expect(extra).toBe(4)
  })

  it('treats a body over 2 MB as unreadable', async () => {
    const capture = vi.fn()
    const status = create(async () => {
      const chunk = new Uint8Array(2 * 1024 * 1024 + 1)
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(chunk)
          controller.close()
        },
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/html' } })
    }, { capture })
    await expect(status.fetch({ airport, day: '2026-06-15' })).resolves.toBeNull()
    expect(capture).toHaveBeenCalledTimes(1)
  })

  it('covers one code and does not fetch for another', async () => {
    let calls = 0
    const status = create(async () => {
      calls += 1
      return htmlResponse(page(''))
    })
    expect(status.coveredAirports).toEqual(['XMP'])
    expect(status.oneAddressPerDay).toBe(true)
    await expect(status.fetch({ airport: 'YYY', day: '2026-06-15' })).resolves.toEqual([])
    expect(calls).toBe(0)
  })

  it('does not throw when the request fails', async () => {
    const status = create(async () => {
      throw new Error('https://board.example/arrivals refused')
    })
    await expect(status.fetch({ airport, day: '2026-06-15' })).resolves.toBeNull()
  })
})
