import { expect, it } from 'vitest'
import { LOCATION_NAME_MAX_LENGTH } from '../../../../shared'
import { nodeEnv } from '../../../core/index'
import { FAKE_PLACE_REF, FAKE_STREET_PLACE_REF, lastTestMapsQuery, lastTestPlaceReference, MAPS_EMBED_FRAME_ORIGIN, mapsForApp, setTestMapsEmbedOff, setTestMapsUnavailable, setTestPlaceReferenceCheck, TEST_SUGGESTIONS_UNAVAILABLE_COOKIE, testSuggestionsForcedOff } from './maps'
import { createNoneMaps } from './none-maps'

const text = 'Villa Rosa 12'

function restoreNodeEnv(previous: string | undefined) {
  if (previous === undefined)
    delete process.env.NODE_ENV
  else
    process.env.NODE_ENV = previous
}

it('uses the fake in test even when MAPS=google and a key are set', async () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  const calls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = async (input) => {
    calls.push(String(input))
    return new Response('no', { status: 200 })
  }
  setTestMapsUnavailable(false)
  try {
    const maps = mapsForApp({ MAPS: 'google', MAPS_API_KEY: 'live-key' })
    const result = await maps.suggestAddresses({
      text,
      sessionToken: 'a1b2c3d4-5555-4555-8555-555555555555',
      language: 'hr',
    })
    expect(result).toEqual({
      available: true,
      attribution: 'Google Maps',
      suggestions: [
        {
          label: `${text}, Grad Proba`,
          name: text,
          address: 'Grad Proba',
          establishment: true,
          provider: 'google',
          placeRef: FAKE_PLACE_REF,
        },
        {
          label: `${text}, ulica`,
          name: `${text}·`,
          address: `${text}, ulica`,
          establishment: false,
          provider: 'google',
          placeRef: FAKE_STREET_PLACE_REF,
        },
      ],
    })
    expect(calls).toEqual([])
    expect(lastTestMapsQuery()?.language).toBe('hr')
  }
  finally {
    globalThis.fetch = original
    restoreNodeEnv(previous)
  }
})

it('keeps the two fake suggestions distinct when the typed text is already at the name limit', async () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  const typed = `·${'a'.repeat(LOCATION_NAME_MAX_LENGTH - 1)}`
  try {
    setTestMapsUnavailable(false)
    const result = await mapsForApp({ MAPS: 'none' }).suggestAddresses({
      text: typed,
      sessionToken: 'a1b2c3d4-5555-4555-8555-555555555555',
      language: 'hr',
    })
    expect(result.available).toBe(true)
    if (!result.available)
      return
    const [establishment, street] = result.suggestions
    expect(establishment?.establishment).toBe(true)
    expect(street?.establishment).toBe(false)
    expect(establishment?.name).not.toBe(street?.name)
    expect(establishment?.address).not.toBe(street?.address)
    expect(establishment?.placeRef).not.toBe(street?.placeRef)
    expect(establishment?.name.length).toBeLessThanOrEqual(LOCATION_NAME_MAX_LENGTH)
    expect(street?.name.length).toBeLessThanOrEqual(LOCATION_NAME_MAX_LENGTH)
  }
  finally {
    restoreNodeEnv(previous)
  }
})

it('answers unavailable when the fake is told to, and when MAPS is none', async () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  try {
    setTestMapsUnavailable(true)
    const maps = mapsForApp({ MAPS: 'none' })
    await expect(maps.suggestAddresses({
      text,
      sessionToken: 'a1b2c3d4-5555-4555-8555-555555555555',
      language: 'en',
    })).resolves.toEqual({ available: false })
  }
  finally {
    setTestMapsUnavailable(false)
    restoreNodeEnv(previous)
  }

  expect(nodeEnv()).not.toBe('production')
  const previousEnv = process.env.NODE_ENV
  process.env.NODE_ENV = 'development'
  try {
    const none = mapsForApp({ MAPS: 'none' })
    await expect(none.suggestAddresses({
      text,
      sessionToken: 'a1b2c3d4-5555-4555-8555-555555555555',
      language: 'hr',
    })).resolves.toEqual({ available: false })
    await expect(createNoneMaps().suggestAddresses({
      text,
      sessionToken: 'a1b2c3d4-5555-4555-8555-555555555555',
      language: 'hr',
    })).resolves.toEqual({ available: false })
    await expect(createNoneMaps().checkPlaceRef('ChIJnone')).resolves.toEqual({ outcome: 'unavailable' })
  }
  finally {
    restoreNodeEnv(previousEnv)
  }
})

it('refuses to build the Google adapter when the key is missing', () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'development'
  const embedKey = 'embed-secret-value'
  try {
    expect(() => mapsForApp({ MAPS: 'google', MAPS_EMBED_KEY: embedKey })).toThrow('MAPS=google requires MAPS_API_KEY')
    try {
      mapsForApp({ MAPS: 'google', MAPS_EMBED_KEY: embedKey })
    }
    catch (error) {
      expect(String(error)).not.toContain(embedKey)
    }
  }
  finally {
    restoreNodeEnv(previous)
  }
})

const embedTarget = {
  name: 'Hotel & Spa',
  address: 'Put 1, Brčici',
  archivedAt: null,
  place: { provider: 'google' as const, placeRef: 'ChIJembedPlace' },
}

it('returns an about:blank Embed URL in test under the server MAPS config, and none when Embed is off', () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  setTestMapsEmbedOff(false)
  try {
    // The e2e server leaves MAPS at its existing value, often `none` with
    // no Embed key. The fake still yields a URL and never calls Google.
    const maps = mapsForApp({ MAPS: 'none' })
    const url = maps.embedUrl(embedTarget, 'hr')
    const parsed = new URL(url ?? '')
    expect(`${parsed.protocol}${parsed.pathname}`).toBe('about:blank')
    expect(new URLSearchParams(parsed.hash.slice(1)).get('placeRef')).toBe('ChIJembedPlace')
    expect(new URLSearchParams(parsed.hash.slice(1)).get('language')).toBe('hr')
    expect(url).not.toContain('Hotel')
    expect(url).not.toContain('Brčici')
    expect(url).not.toContain('key=')
    const withoutKey = mapsForApp({ MAPS: 'google', MAPS_API_KEY: 'live-key' }).embedUrl(embedTarget, 'en')
    expect(withoutKey).toContain('placeRef=ChIJembedPlace')
    expect(withoutKey).toContain('language=en')
    expect(withoutKey).not.toContain('live-key')
    expect(maps.embedUrl({ ...embedTarget, archivedAt: '2026-01-01T00:00:00.000Z' }, 'hr')).toBeNull()
    expect(maps.embedUrl({ ...embedTarget, place: null }, 'hr')).toBeNull()

    setTestMapsEmbedOff(true)
    expect(maps.embedUrl(embedTarget, 'hr')).toBeNull()
  }
  finally {
    setTestMapsEmbedOff(false)
    restoreNodeEnv(previous)
  }
})

it('returns the place-reference check the test set, and records the reference', async () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  try {
    setTestPlaceReferenceCheck({ outcome: 'replaced', placeRef: 'ChIJnext' })
    const maps = mapsForApp({ MAPS: 'none' })
    await expect(maps.checkPlaceRef(FAKE_PLACE_REF)).resolves.toEqual({
      outcome: 'replaced',
      placeRef: 'ChIJnext',
    })
    expect(lastTestPlaceReference()).toBe(FAKE_PLACE_REF)
  }
  finally {
    setTestPlaceReferenceCheck({ outcome: 'unavailable' })
    restoreNodeEnv(previous)
  }
})

it('reads the suggestions-off cookie only in test, and only for that caller', () => {
  const previous = process.env.NODE_ENV
  const mark = `${TEST_SUGGESTIONS_UNAVAILABLE_COOKIE}=1`
  process.env.NODE_ENV = 'test'
  try {
    expect(testSuggestionsForcedOff(null)).toBe(false)
    expect(testSuggestionsForcedOff('better-auth.session_token=abc')).toBe(false)
    expect(testSuggestionsForcedOff(`better-auth.session_token=abc; ${mark}`)).toBe(true)
    expect(testSuggestionsForcedOff(`${TEST_SUGGESTIONS_UNAVAILABLE_COOKIE}=0`)).toBe(false)
  }
  finally {
    process.env.NODE_ENV = 'production'
    expect(testSuggestionsForcedOff(mark)).toBe(false)
    restoreNodeEnv(previous)
  }
})

it('records an operating area and a country, and still returns both suggestions', async () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'test'
  setTestMapsUnavailable(false)
  const area = { latitude: 12.5, longitude: -7.25, radiusM: 15000 }
  const query = {
    text: 'Hotel Primjer',
    sessionToken: 'a1b2c3d4-5555-4555-8555-555555555555',
    language: 'hr',
    area,
    country: 'HR',
  }
  try {
    const result = await mapsForApp({ MAPS: 'google', MAPS_API_KEY: 'live-key' }).suggestAddresses(query)
    expect(result.available).toBe(true)
    if (!result.available)
      return
    expect(result.suggestions).toHaveLength(2)
    expect(lastTestMapsQuery()).toEqual(query)
  }
  finally {
    restoreNodeEnv(previous)
  }
})

it('builds no Embed URL for MAPS=none, and a place URL when google has an Embed key', () => {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'development'
  try {
    const none = mapsForApp({ MAPS: 'none', MAPS_EMBED_KEY: 'embed-live-key' })
    expect(none.embedUrl(embedTarget, 'hr')).toBeNull()
    const missing = mapsForApp({ MAPS: 'google', MAPS_API_KEY: 'live-key' })
    expect(missing.embedUrl(embedTarget, 'hr')).toBeNull()
    const google = mapsForApp({ MAPS: 'google', MAPS_API_KEY: 'live-key', MAPS_EMBED_KEY: 'embed-live-key' })
    const url = google.embedUrl(embedTarget, 'en')
    const parsed = new URL(url ?? '')
    expect(`${parsed.origin}${parsed.pathname}`).toBe('https://www.google.com/maps/embed/v1/place')
    expect(parsed.origin).toBe(MAPS_EMBED_FRAME_ORIGIN)
    expect(parsed.searchParams.get('key')).toBe('embed-live-key')
    expect(parsed.searchParams.get('q')).toBe('place_id:ChIJembedPlace')
    expect(url).not.toContain('Hotel')
  }
  finally {
    restoreNodeEnv(previous)
  }
})
