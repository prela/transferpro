import type { EmbedTarget, MapsPort, PlaceReferenceCheck, SuggestAddressesQuery, SuggestAddressesResult } from '../maps-port'
import { z } from 'zod'
import { LOCATION_ADDRESS_MAX_LENGTH, LOCATION_NAME_MAX_LENGTH, PLACE_REF_MAX_LENGTH } from '../../../../shared'
import { nodeEnv } from '../../../core/index'
import { embeddable } from '../maps-port'
import { navigationLink } from './navigation-link'

/** Places API (New) autocomplete. Suggestions do not call Place Details (ADR-0031). */
const AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete'

/**
 * Place Details (New) for one stored id. The field mask is `id` and nothing
 * else, so the call stays on the free IDs Only SKU (ADR-0052).
 */
const PLACE_DETAILS_URL = 'https://places.googleapis.com/v1/places'

/** The only field this check may ask for. A wider mask would be billed. */
const PLACE_ID_FIELD_MASK = 'id'

/**
 * Maps Embed place mode. The query is `place_id:` and the stored reference.
 * The address and the name are not parameters (ADR-0052).
 */
const EMBED_URL = 'https://www.google.com/maps/embed/v1/place'

/**
 * Origin of {@link EMBED_URL}. Production CSP `frame-src` names this and
 * nothing else (ADR-0072). The path and the key stay off the header.
 */
export const MAPS_EMBED_FRAME_ORIGIN = new URL(EMBED_URL).origin

/**
 * A few seconds. A hang on autocomplete or on the id check becomes
 * "unavailable", so the form stays plain text and a stored reference stays.
 */
const PLACES_TIMEOUT_MS = 4000

/** Named on the suggestion list whenever Google supplied the rows. */
export const GOOGLE_ATTRIBUTION = 'Google Maps'

/**
 * A prediction is an establishment when its types contain one of these.
 * Google does not promise `establishment` on every place, so the transfer
 * types are listed too (ADR-0061). The list is this adapter's, not the domain's.
 */
const ESTABLISHMENT_TYPES = new Set<string>([
  'establishment',
  'point_of_interest',
  'airport',
  'international_airport',
  'train_station',
  'bus_station',
  'transit_station',
  'ferry_terminal',
  'marina',
  'lodging',
  'hotel',
])

export interface PlacesHttpResponse {
  readonly status: number
  readonly body: string
}

export type PlacesHttp = (
  url: string,
  init: {
    readonly method?: 'GET' | 'POST'
    readonly body?: string
    readonly headers: Record<string, string>
    readonly signal: AbortSignal
  },
) => Promise<PlacesHttpResponse>

const unavailable: SuggestAddressesResult = { available: false }

const placeDetailsSchema = z.object({
  id: z.string(),
})

const placeErrorSchema = z.object({
  error: z.object({
    status: z.string(),
  }).optional(),
})

const predictionTextSchema = z.object({
  text: z.string(),
})

const autocompleteSchema = z.object({
  suggestions: z.array(z.object({
    placePrediction: z.object({
      placeId: z.string(),
      text: predictionTextSchema,
      structuredFormat: z.object({
        mainText: predictionTextSchema.optional(),
        secondaryText: predictionTextSchema.optional(),
      }).optional(),
      types: z.array(z.string()).optional(),
    }).optional(),
  })).optional(),
})

/**
 * Google Places autocomplete, plus the Embed URL.
 * The Places key stays in the header. The Embed key is a second key and
 * is the `key` query of the Embed URL only. Suggestions do not use it.
 * The body has the typed text, the session token, and the language.
 * An operating area adds `locationBias.circle`. A country adds `regionCode`.
 * Neither is a restriction: the body never carries `locationRestriction`
 * or `includedRegionCodes` (ADR-0063). With neither, the body is as before.
 */
export function createGoogleMaps(
  apiKey: string,
  http: PlacesHttp = fetchPlaces,
  embedKey?: string,
): MapsPort {
  return {
    async suggestAddresses(query) {
      try {
        const response = await http(AUTOCOMPLETE_URL, {
          body: JSON.stringify(autocompleteBody(query)),
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'X-Goog-Api-Key': apiKey,
          },
          signal: AbortSignal.timeout(PLACES_TIMEOUT_MS),
        })
        if (response.status !== 200)
          return unavailable
        return mapSuggestions(response.body)
      }
      catch {
        return unavailable
      }
    },
    navigationLink,
    embedUrl(target, language) {
      return googleEmbedUrl(embedKey, target, language)
    },
    async checkPlaceRef(placeRef) {
      // A hang, a bad key, or a body we cannot read is unavailable.
      // That outcome never clears a stored reference (ADR-0052).
      try {
        const response = await http(`${PLACE_DETAILS_URL}/${encodeURIComponent(placeRef)}`, {
          method: 'GET',
          headers: {
            'X-Goog-Api-Key': apiKey,
            'X-Goog-FieldMask': PLACE_ID_FIELD_MASK,
          },
          signal: AbortSignal.timeout(PLACES_TIMEOUT_MS),
        })
        return mapPlaceCheck(placeRef, response.status, response.body)
      }
      catch {
        return { outcome: 'unavailable' }
      }
    },
  }
}

/**
 * Today's body, plus a circle when the Tenant has an area and a ccTLD when
 * it has a country. The circle prefers that area and still returns places
 * outside it. `regionCode` is Google's code, not the ISO code the domain stores.
 */
function autocompleteBody(query: SuggestAddressesQuery): {
  input: string
  sessionToken: string
  languageCode: string
  locationBias?: {
    circle: {
      center: { latitude: number, longitude: number }
      radius: number
    }
  }
  regionCode?: string
} {
  return {
    input: query.text,
    sessionToken: query.sessionToken,
    languageCode: query.language,
    ...(query.area === undefined
      ? {}
      : {
          locationBias: {
            circle: {
              center: {
                latitude: query.area.latitude,
                longitude: query.area.longitude,
              },
              radius: query.area.radiusM,
            },
          },
        }),
    ...(query.country === undefined ? {} : { regionCode: googleRegionCode(query.country) }),
  }
}

/**
 * Google's ccTLD. The United Kingdom is `uk`; every other assigned alpha-2
 * we store is already the ccTLD in lowercase (ADR-0063).
 */
function googleRegionCode(iso: string): string {
  if (iso === 'GB')
    return 'uk'
  return iso.toLowerCase()
}

/**
 * Place mode, or null when the Embed is not configured or the Location
 * has no map. This builds a string. It does not call Google.
 */
function googleEmbedUrl(embedKey: string | undefined, target: EmbedTarget, language: string): string | null {
  if (embedKey === undefined || !embeddable(target))
    return null
  const params = new URLSearchParams({
    key: embedKey,
    q: `place_id:${target.place.placeRef}`,
    language,
  })
  return `${EMBED_URL}?${params.toString()}`
}

/**
 * `NOT_FOUND` is the only answer that means the id is gone. An invalid-id
 * answer (`INVALID_REQUEST`) and every other failure is unavailable: that
 * more often means our request is wrong than that the place was removed
 * (ADR-0052). A 200 with a different id is replaced, and the id is the one
 * Google sent. An empty id is not a replacement.
 */
function mapPlaceCheck(requested: string, status: number, body: string): PlaceReferenceCheck {
  if (status === 200) {
    const id = readPlaceId(body)
    if (id === null || id.length === 0)
      return { outcome: 'unavailable' }
    if (id === requested)
      return { outcome: 'same' }
    return { outcome: 'replaced', placeRef: id }
  }
  if (readErrorStatus(body) === 'NOT_FOUND')
    return { outcome: 'gone' }
  return { outcome: 'unavailable' }
}

function readPlaceId(body: string): string | null {
  let json: unknown
  try {
    json = JSON.parse(body)
  }
  catch {
    return null
  }
  const parsed = placeDetailsSchema.safeParse(json)
  return parsed.success ? parsed.data.id : null
}

function readErrorStatus(body: string): string | null {
  let json: unknown
  try {
    json = JSON.parse(body)
  }
  catch {
    return null
  }
  const parsed = placeErrorSchema.safeParse(json)
  return parsed.success ? parsed.data.error?.status ?? null : null
}

/** Empty is dropped. Longer than the field allows is dropped. */
function nonEmptyWithin(value: string, max: number): boolean {
  return value.length > 0 && value.length <= max
}

/**
 * Name is `mainText`. An establishment's address is `secondaryText` when
 * that field is present, including a blank one, which is then dropped.
 * A missing `secondaryText` uses the full text. A street address always
 * uses the full text. One autocomplete answer; no Place Details call.
 */
function mapSuggestions(body: string): SuggestAddressesResult {
  let json: unknown
  try {
    json = JSON.parse(body)
  }
  catch {
    return unavailable
  }
  const parsed = autocompleteSchema.safeParse(json)
  if (!parsed.success)
    return unavailable
  const suggestions = []
  for (const row of parsed.data.suggestions ?? []) {
    const prediction = row.placePrediction
    if (!prediction)
      continue
    const label = prediction.text.text.trim()
    const name = prediction.structuredFormat?.mainText?.text.trim() ?? ''
    const establishment = (prediction.types ?? []).some(type => ESTABLISHMENT_TYPES.has(type))
    const secondary = prediction.structuredFormat?.secondaryText
    const address = !establishment || secondary === undefined
      ? label
      : secondary.text.trim()
    const placeRef = prediction.placeId.trim()
    if (!nonEmptyWithin(label, LOCATION_ADDRESS_MAX_LENGTH))
      continue
    if (!nonEmptyWithin(name, LOCATION_NAME_MAX_LENGTH))
      continue
    if (!nonEmptyWithin(address, LOCATION_ADDRESS_MAX_LENGTH))
      continue
    if (!nonEmptyWithin(placeRef, PLACE_REF_MAX_LENGTH))
      continue
    suggestions.push({
      label,
      name,
      address,
      establishment,
      provider: 'google' as const,
      placeRef,
    })
  }
  return {
    available: true,
    suggestions,
    attribution: GOOGLE_ATTRIBUTION,
  }
}

async function fetchPlaces(url: string, init: {
  readonly method?: 'GET' | 'POST'
  readonly body?: string
  readonly headers: Record<string, string>
  readonly signal: AbortSignal
}): Promise<PlacesHttpResponse> {
  // Tests use the fake adapter. A stubbed client is passed in unit tests.
  if (nodeEnv() === 'test')
    throw new Error('Maps tests must not call Google.')
  const method = init.method ?? 'POST'
  const response = await fetch(url, {
    method,
    headers: init.headers,
    body: method === 'GET' ? undefined : init.body,
    signal: init.signal,
  })
  return { status: response.status, body: await response.text() }
}
