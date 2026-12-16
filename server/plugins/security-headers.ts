import { loadAppEnv, nodeEnv } from '../core/index'
import { responseSecurityHeaders } from '../http/security-headers'
import { MAPS_EMBED_FRAME_ORIGIN } from '../modules/locations'

/**
 * Sets the baseline on every response this process serves.
 * Registered after boot. The hook runs before the handler, so an error
 * response keeps the same headers (ADR-0072).
 */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('request', (event) => {
    const headers = responseSecurityHeaders({
      nodeEnv: nodeEnv(),
      // Boot already parsed this with Zod. The policy takes the origin only.
      sentryDsn: loadAppEnv().SENTRY_DSN,
      embedOrigin: MAPS_EMBED_FRAME_ORIGIN,
    })
    if (headers === null)
      return
    for (const [name, value] of Object.entries(headers))
      setResponseHeader(event, name, value)
  })
})
