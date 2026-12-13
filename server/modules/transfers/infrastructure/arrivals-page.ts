import type { DefaultTreeAdapterTypes } from 'parse5'
import type { Logger } from '../../../core/index'
import type { FlightStatusPort } from './flight-landing'
import { Buffer } from 'node:buffer'
import { parse } from 'parse5'
import { z } from 'zod'
import { addCalendarDays, calendarDateInTimeZone, FLIGHT_ASK_EVERY_MINUTES, flightDesignator, instantFromWallClock } from '../../../../shared'
import { captureServerException, getLogger } from '../../../core/index'

/**
 * Public arrivals page for the one airport in the server env.
 * Named after the kind of source, not after an airport. ADR-0070.
 * parse5 only parses. It runs no script and it is not a browser DOM.
 * The embedded row JSON is checked with Zod, which is already a dependency.
 * `fetch` never throws. A blocked page pauses this process; a restart forgets it.
 */

const ZONE = 'Europe/Zagreb'
const USER_AGENT = 'TransferPro/arrivals-page'
const READ_LIMIT_MS = 10_000
const MAX_BYTES = 2 * 1024 * 1024
const MAX_REDIRECTS = 3
const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000
/** Four asks. The schedule is every 15 minutes, so this is one hour. */
const PAUSE_FLOOR_MS = FLIGHT_ASK_EVERY_MINUTES * 4 * 60 * 1000
const PAUSE_CAP_MS = 2 * 60 * 60 * 1000
/** A status is a short label. Anything longer could be page text, which stays off the log. */
const MAX_WORD = 40

const CHALLENGE = /cf-challenge|g-recaptcha|h-captcha|just a moment|attention required/i

const LANDED = new Set(['sletio', 'sletjela', 'sletjelo', 'landed'])
const CANCELLED = new Set(['otkazan', 'otkazano', 'otkazana', 'cancelled', 'canceled'])
const DIVERTED = new Set(['preusmjeren', 'preusmjereno', 'preusmjerena', 'diverted'])

const itemSchema = z.object({
  FlgtCode: z.string().optional(),
  FlightCodeShare: z.string().nullable().optional(),
  SchDateTime: z.string().nullable().optional(),
  EstDateTime: z.string().nullable().optional(),
  ActDateTime: z.string().nullable().optional(),
  SchTimeCro: z.string().nullable().optional(),
  EstTimeCro: z.string().nullable().optional(),
  ActTimeCro: z.string().nullable().optional(),
})

type Element = DefaultTreeAdapterTypes.Element

interface ArrivalRow {
  readonly arrivalAirport: string
  readonly status: 'expected' | 'landed' | 'cancelled' | 'diverted'
  readonly expectedArrival: string | null
  readonly landedAt: string | null
  readonly designators: readonly string[]
}

type Loaded
  = | { readonly kind: 'html', readonly html: string }
    | { readonly kind: 'blocked', readonly retryAfter: string | null }
    | { readonly kind: 'fail' }

export function createArrivalsPageStatus(options: {
  readonly airport: string
  readonly pageUrl: string
  readonly fetch?: typeof fetch
  readonly now?: () => Date
  readonly log?: Logger
  readonly capture?: (error: unknown) => void
}): FlightStatusPort {
  const airport = options.airport.toUpperCase()
  const pageFetch = options.fetch ?? globalThis.fetch
  const now = options.now ?? (() => new Date())
  // Resolved on the first unknown word, so building the adapter does not require boot.
  const log = options.log
  const capture = options.capture ?? captureServerException
  // The next ask after a block. Process memory: a restart clears it.
  let pausedUntil = 0
  // One cycle asks up to three days a few seconds apart. The next cycle is 15 minutes later.
  let seenWords = new Set<string>()
  let wordsAt = 0

  function noteWord(word: string, at: number): void {
    // A long string or one with a slash could be an address. It stays off the log.
    if (word.length === 0 || word.length > MAX_WORD || word.includes('/') || word.includes('http'))
      return
    if (wordsAt === 0 || at - wordsAt > 60_000) {
      seenWords = new Set()
      wordsAt = at
    }
    const key = word.toLowerCase()
    if (seenWords.has(key))
      return
    seenWords.add(key)
    // The word is the only page text on the line, so the list can grow from a real page.
    const logger = log ?? getLogger()
    logger.info({ outcome: 'status-word', word }, 'flight status word')
  }

  function pause(at: number, retryAfter: string | null): void {
    const requested = retryAfterMs(retryAfter, at)
    // The ask at exactly one hour is the fourth cycle, so it still sends nothing.
    // The 2-hour cap stays exact: the ask at that instant may send.
    const floor = PAUSE_FLOOR_MS + 1
    const wait = Math.min(PAUSE_CAP_MS, Math.max(floor, requested))
    pausedUntil = at + wait
  }

  return {
    coveredAirports: [airport],
    // Each day has its own address. The cycle asks yesterday, today, and tomorrow.
    oneAddressPerDay: true,
    async fetch(query, outer) {
      const at = now()
      // A page of one airport must not answer for another code.
      if (query.airport.toUpperCase() !== airport)
        return []
      if (at.getTime() < pausedUntil)
        return null
      const limit = deadline(outer)
      let reported = false
      // One event per unreadable read. The message is fixed so a URL cannot leak into the tracker.
      const report = (): null => {
        if (!reported) {
          reported = true
          capture(new Error('Arrivals page is unreadable'))
        }
        return null
      }
      try {
        const address = addressFor(options.pageUrl, query.day)
        if (address === null)
          return report()
        const loaded = await load(address, limit.signal, pageFetch)
        if (loaded.kind === 'blocked') {
          pause(at.getTime(), loaded.retryAfter)
          return report()
        }
        if (loaded.kind !== 'html')
          return report()
        const board = readBoard(loaded.html, airport, query.day, at, word => noteWord(word, at.getTime()))
        if (!board.readable)
          return report()
        return board.arrivals
      }
      catch {
        return report()
      }
      finally {
        limit.stop()
      }
    },
  }
}

/**
 * One 10-second budget for every request this read makes, including redirects.
 * The cycle's signal is the budget shared by yesterday, today, and tomorrow.
 * Whichever ends first aborts the request that is still running.
 */
function deadline(outer: AbortSignal | undefined): { signal: AbortSignal, stop: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), READ_LIMIT_MS)
  const onOuter = () => controller.abort()
  if (outer) {
    if (outer.aborted)
      controller.abort()
    else
      outer.addEventListener('abort', onOuter, { once: true })
  }
  return {
    signal: controller.signal,
    stop() {
      clearTimeout(timer)
      if (outer)
        outer.removeEventListener('abort', onOuter)
    },
  }
}

function retryAfterMs(header: string | null, at: number): number {
  if (header === null)
    return 0
  const text = header.trim()
  if (text === '')
    return 0
  const seconds = Number(text)
  if (Number.isFinite(seconds))
    return seconds * 1000
  const parsed = Date.parse(text)
  if (Number.isNaN(parsed))
    return 0
  return parsed - at
}

function addressFor(pageUrl: string, day: string | undefined): string | null {
  let url: URL
  try {
    url = new URL(pageUrl)
  }
  catch {
    return null
  }
  if (url.protocol !== 'https:')
    return null
  if (day === undefined)
    return url.toString()
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!match)
    return null
  // The page's own day address is day.month.year with a trailing dot.
  url.searchParams.set('date', `${match[3]}.${match[2]}.${match[1]}.`)
  return url.toString()
}

async function load(start: string, signal: AbortSignal, pageFetch: typeof fetch): Promise<Loaded> {
  let current = start
  for (let followed = 0; ; followed++) {
    if (signal.aborted)
      return { kind: 'fail' }
    let response: Response
    try {
      response = await pageFetch(current, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        signal,
        headers: {
          'accept': 'text/html',
          'user-agent': USER_AGENT,
        },
      })
    }
    catch {
      return { kind: 'fail' }
    }
    if (response.status === 403 || response.status === 429) {
      const retryAfter = response.headers.get('retry-after')
      await response.body?.cancel().catch(() => {})
      return { kind: 'blocked', retryAfter }
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (followed >= MAX_REDIRECTS || location === null)
        return { kind: 'fail' }
      let next: URL
      try {
        next = new URL(location, current)
      }
      catch {
        return { kind: 'fail' }
      }
      // Public https only. A redirect to anything else is unreadable, and it is not followed.
      if (next.protocol !== 'https:')
        return { kind: 'fail' }
      current = next.toString()
      continue
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {})
      return { kind: 'fail' }
    }
    const html = await readBody(response, signal)
    if (html === null)
      return { kind: 'fail' }
    if (CHALLENGE.test(html))
      return { kind: 'blocked', retryAfter: null }
    return { kind: 'html', html }
  }
}

async function readBody(response: Response, signal: AbortSignal): Promise<string | null> {
  const declared = response.headers.get('content-length')
  if (declared !== null && Number(declared) > MAX_BYTES) {
    await response.body?.cancel().catch(() => {})
    return null
  }
  const reader = response.body?.getReader()
  if (!reader)
    return null
  const chunks: Uint8Array[] = []
  let size = 0
  const onAbort = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done)
        break
      size += value.byteLength
      if (size > MAX_BYTES) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
    if (signal.aborted)
      return null
    return Buffer.concat(chunks).toString('utf8')
  }
  catch {
    return null
  }
  finally {
    signal.removeEventListener('abort', onAbort)
  }
}

function readBoard(
  html: string,
  airport: string,
  day: string | undefined,
  fetchedAt: Date,
  note: (word: string) => void,
): { readonly readable: boolean, readonly arrivals: ArrivalRow[] } {
  const document = parse(html)
  const dataRows: Element[] = []
  let board = false
  walk(document, (element) => {
    const names = classNames(element)
    if (!names.includes('flight-row'))
      return
    board = true
    if (!names.includes('heading'))
      dataRows.push(element)
  })
  // No board means the page changed shape. An empty day still has the heading row.
  if (!board)
    return { readable: false, arrivals: [] }
  const arrivals: ArrivalRow[] = []
  let understood = false
  for (const row of dataRows) {
    const read = readRow(row, airport, day, fetchedAt, note)
    if (read === null)
      continue
    understood = true
    if (read !== 'skip')
      arrivals.push(read)
  }
  // Data rows we could not read are a broken page, not an empty day.
  if (dataRows.length > 0 && !understood)
    return { readable: false, arrivals: [] }
  return { readable: true, arrivals }
}

/**
 * `skip` is a row we understood that must write nothing: it says landed and has no landing time.
 * Landed is never inferred from the clock, the estimate, or the scheduled time.
 */
function readRow(
  row: Element,
  airport: string,
  day: string | undefined,
  fetchedAt: Date,
  note: (word: string) => void,
): ArrivalRow | 'skip' | null {
  const raw = attribute(row, 'data-item')
  if (raw === undefined)
    return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  }
  catch {
    return null
  }
  const item = itemSchema.safeParse(json)
  if (!item.success)
    return null
  const designators = designatorsOf(item.data.FlgtCode, item.data.FlightCodeShare)
  if (designators.length === 0)
    return null
  const status = classify(statusWord(row), note)
  const scheduled = resolveWallClock(item.data.SchDateTime, item.data.SchTimeCro, day, fetchedAt)
  // A clock-only estimate stays on the flight's own date, then the day's address.
  const estimate = resolveWallClock(item.data.EstDateTime, item.data.EstTimeCro, datePart(item.data.SchDateTime) ?? day, fetchedAt)
  const expected = estimate ?? scheduled
  if (status === 'landed') {
    const landed = resolveWallClock(item.data.ActDateTime, item.data.ActTimeCro, datePart(item.data.SchDateTime) ?? day, fetchedAt)
    if (landed === null)
      return 'skip'
    return {
      arrivalAirport: airport,
      status: 'landed',
      expectedArrival: expected?.toISOString() ?? null,
      landedAt: landed.toISOString(),
      designators,
    }
  }
  if (expected === null)
    return null
  return {
    arrivalAirport: airport,
    status,
    expectedArrival: expected.toISOString(),
    landedAt: null,
    designators,
  }
}

function classify(word: string, note: (word: string) => void): ArrivalRow['status'] {
  const key = word.trim().replace(/\s+/g, ' ').toLowerCase()
  if (LANDED.has(key))
    return 'landed'
  if (CANCELLED.has(key))
    return 'cancelled'
  if (DIVERTED.has(key))
    return 'diverted'
  // Any other word, including one we have not seen, only refreshes the estimate.
  if (key.length > 0)
    note(word.trim().replace(/\s+/g, ' '))
  return 'expected'
}

function designatorsOf(code: string | undefined, share: string | null | undefined): string[] {
  const found: string[] = []
  const seen = new Set<string>()
  const parts = [code ?? '', ...(share ?? '').split(',')]
  for (const part of parts) {
    // Same normalisation as a Transfer. An ICAO form is not translated into another code.
    const designator = flightDesignator(part.trim())
    if (designator === null || seen.has(designator))
      continue
    seen.add(designator)
    found.push(designator)
  }
  return found
}

function resolveWallClock(
  dateTime: string | null | undefined,
  clock: string | null | undefined,
  dayHint: string | undefined,
  fetchedAt: Date,
): Date | null {
  const fromDateTime = wallFromDateTime(dateTime)
  if (fromDateTime)
    return fromDateTime
  const time = normalizeClock(clock)
  if (time === null)
    return null
  const day = dayHint ?? nearestDay(time, fetchedAt)
  if (day === null)
    return null
  return wallInstant(`${day}T${time}`)
}

function wallFromDateTime(value: string | null | undefined): Date | null {
  if (value == null || value === '')
    return null
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(value)
  if (!match)
    return null
  return wallInstant(`${match[1]}T${match[2]}`)
}

function datePart(value: string | null | undefined): string | undefined {
  if (value == null)
    return undefined
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value)
  return match?.[1]
}

function normalizeClock(value: string | null | undefined): string | null {
  if (value == null)
    return null
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim())
  if (!match)
    return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59)
    return null
  return `${match[1]}:${match[2]}`
}

function nearestDay(clock: string, fetchedAt: Date): string | null {
  const today = calendarDateInTimeZone(ZONE, fetchedAt)
  const days = [addCalendarDays(today, -1), today, addCalendarDays(today, 1)]
  let best: { day: string, distance: number } | undefined
  for (const day of days) {
    const instant = wallInstant(`${day}T${clock}`)
    if (instant === null)
      continue
    const distance = Math.abs(instant.getTime() - fetchedAt.getTime())
    if (distance > TWELVE_HOURS_MS)
      continue
    // A tie prefers today, so yesterday does not win over the day we are in.
    if (!best || distance < best.distance || (distance === best.distance && day === today))
      best = { day, distance }
  }
  return best?.day ?? null
}

function wallInstant(wall: string): Date | null {
  try {
    return instantFromWallClock(wall, ZONE)
  }
  catch {
    return null
  }
}

function statusWord(row: Element): string {
  let word = ''
  walk(row, (element) => {
    if (word.length > 0 || !classNames(element).includes('flight-status'))
      return
    word = element.childNodes
      .filter((child): child is DefaultTreeAdapterTypes.TextNode => child.nodeName === '#text')
      .map(child => child.value)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  })
  return word
}

function classNames(element: Element): string[] {
  return (attribute(element, 'class') ?? '').split(/\s+/).filter(name => name.length > 0)
}

function attribute(element: Element, name: string): string | undefined {
  return element.attrs.find(item => item.name === name)?.value
}

function walk(node: DefaultTreeAdapterTypes.ParentNode, visit: (element: Element) => void): void {
  for (const child of node.childNodes) {
    if (!isElement(child))
      continue
    visit(child)
    walk(child, visit)
  }
}

function isElement(node: DefaultTreeAdapterTypes.Node): node is Element {
  return 'tagName' in node
}
