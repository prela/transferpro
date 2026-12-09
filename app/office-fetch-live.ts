/**
 * Nuxt 4.7.1 writes environment-specific fetch templates. Auto-imported
 * `$fetch` comes from `fetch.client.mjs`, which still captures the function
 * once (`globalThis.$fetch ||= ofetch.create(...)`). A later assignment to
 * `globalThis.$fetch` would not reach auto-imported `$fetch` or
 * `useRequestFetch`. This turns those exports into a call through the
 * current global, which the expected-tenant plugin replaces.
 *
 * The strings are the ones Nuxt's templates emit today. A client build
 * fails when those templates are missing or no longer contain them, so a
 * Nuxt upgrade cannot drop the office Tenant claim silently.
 */
const liveCaller = `const officeFetchCaller = (...args) => globalThis.$fetch(...args)
officeFetchCaller.raw = (...args) => globalThis.$fetch.raw(...args)
officeFetchCaller.create = (...args) => globalThis.$fetch.create(...args)
officeFetchCaller.native = (...args) => globalThis.$fetch.native(...args)
export const $fetch = officeFetchCaller`

const clientCapturedExport = 'export const $fetch = /*#__PURE__*/ (() => globalThis.$fetch ||= _$fetch.create({ baseURL: baseURL() }))()'
const clientLiveExport = `globalThis.$fetch ||= _$fetch.create({ baseURL: baseURL() })
${liveCaller}`

const serverCapturedExport = 'export const $fetch = globalThis.$fetch'

const compatLiveModule = `import { $fetch as _compatFetch } from '#build/fetch'
globalThis.$fetch ||= _compatFetch
${liveCaller}
`

/**
 * Nuxt's virtual plugin resolves the template to `virtual:nuxt:` plus an
 * encoded path. Nuxt 4.7.1's client build uses `#build/fetch.client.mjs`.
 * Older ids still use `.nuxt/fetch.mjs` under `.nuxt` or
 * `node_modules/.cache/nuxt/.nuxt`. A query string from Vite is ignored.
 * A leading NUL is Vite's mark for a virtual module. Backslashes are the
 * Windows form of the same path. Any other id, including one that merely
 * contains "fetch", is left alone.
 */
const virtualPrefix = 'virtual:nuxt:'
const generatedFetchFiles = new Set(['fetch.mjs', 'fetch.client.mjs', 'fetch.server.mjs'])

interface OfficeFetchPluginContext {
  environment?: { name?: string }
}

export function liveDollarFetchExport(code: string): string | undefined {
  const normalized = code.replaceAll('\r\n', '\n')
  if (normalized.includes(clientCapturedExport))
    return normalized.replace(clientCapturedExport, clientLiveExport)
  if (normalized.includes('import { $fetch } from \'#build/fetch\'') && normalized.includes('export { $fetch }'))
    return compatLiveModule
  if (normalized.includes(serverCapturedExport))
    return normalized.replace(serverCapturedExport, liveCaller)
  return undefined
}

function isGeneratedFetchModuleId(id: string): boolean {
  const bare = id.replace(/^\0/, '').split('?')[0] ?? ''
  const encoded = bare.startsWith(virtualPrefix) ? bare.slice(virtualPrefix.length) : bare
  const normalized = decodeURIComponent(encoded).replaceAll('\\', '/')
  const fileName = normalized.split('/').pop() ?? ''
  if (!generatedFetchFiles.has(fileName))
    return false
  return normalized.startsWith('#build/')
    || normalized.startsWith('.nuxt/')
    || normalized.includes('/.nuxt/')
}

function environmentName(context: OfficeFetchPluginContext): string | undefined {
  const name = context.environment?.name
  if (name === undefined || name === '')
    return undefined
  return name
}

function missingExportError(): Error {
  return new Error(
    `office-fetch-live: the generated fetch module does not contain \`${clientCapturedExport}\` or \`${serverCapturedExport}\`. Auto-imported $fetch would keep the function captured before the expected-tenant plugin replaces globalThis.$fetch.`,
  )
}

/**
 * Vite plugin. `buildEnd` runs for a production build, not for `nuxt dev`.
 * Client and server builds share one plugin object, so a server rewrite
 * must not count as the client one. Nuxt 4.7.1 with
 * `experimental.viteEnvironmentApi` off still builds client and server
 * separately, and Vite sets `this.environment.name` to `client` and `ssr`
 * on both. A rewrite with no environment name is not stored as the
 * client rewrite: counting it as one would let a server rewrite hide a
 * client miss. `buildEnd` with no name still requires that client
 * rewrite. A transform error can be
 * reported as the later `buildEnd` error, so a module that was seen
 * without the export fails again there with the same message.
 */
export function officeFetchLivePlugin() {
  const rewritten = new Set<string>()
  const missingExport = new Set<string>()
  return {
    name: 'office-fetch-live',
    enforce: 'pre' as const,
    transform(this: OfficeFetchPluginContext, code: string, id: string) {
      if (!isGeneratedFetchModuleId(id))
        return
      const next = liveDollarFetchExport(code)
      const name = environmentName(this)
      if (next === undefined) {
        // An unnamed build may be the client one. Record it so `buildEnd`
        // still fails closed when the export string is gone.
        missingExport.add(name ?? 'client')
        throw missingExportError()
      }
      if (name !== undefined)
        rewritten.add(name)
      return next
    },
    buildEnd(this: OfficeFetchPluginContext) {
      const name = environmentName(this)
      // `ssr` is the server build. Any other named build is not the client
      // check. An unnamed build still has to prove the client rewrite,
      // because that is the build a missing name used to impersonate.
      if (name !== undefined && name !== 'client')
        return
      if (missingExport.has('client'))
        throw missingExportError()
      if (!rewritten.has('client')) {
        throw new Error(
          `office-fetch-live: the client build did not rewrite the generated fetch module. Expected to replace \`${clientCapturedExport}\`.`,
        )
      }
    },
  }
}
