/**
 * Kernel entry. No Drizzle, pg-boss, or Nuxt.
 * Application code enqueues here. The adapter lives in infrastructure.ts.
 * Env is parsed here so boot can reject a bad config before that adapter loads.
 */
import type { LogLevel } from './logger'
import { Buffer } from 'node:buffer'
import process from 'node:process'
import { z } from 'zod'
import { bundledMigrationCount } from './bundled-migrations'
import { configureLogger, logLevels } from './logger'
import { assertMigrationCounts, guardReadiness } from './readiness'

export { bundledMigrationCount } from './bundled-migrations'
export { hideDatabaseError, postgresErrorCode } from './database-error'
export { assertJobPayload, JobPayloadError, jobPayloads } from './job-payloads'
export { configureLogger, createLogger, currentRequestId, currentTenantId, endRequestLog, getLogger, handleLoggedError, openRequestLog, resolveRequestId, runWithRequestId } from './logger'
export type { Logger, LogLevel } from './logger'
export { assertMigrationCounts } from './readiness'
export { captureServerException } from './sentry'

/**
 * Runtime configuration, parsed once at boot.
 * The migrator URL is absent: migrations are not a runtime connection.
 */
export interface AppEnv {
  readonly DATABASE_URL: string
  readonly AUTH_DATABASE_URL: string
  readonly QUEUE_DATABASE_URL: string
  /**
   * `transferpro_platform`. Directory reads and renames only.
   * The migrator URL is still not a field of this object.
   */
  readonly PLATFORM_DATABASE_URL: string
  readonly BETTER_AUTH_SECRET: string
  readonly BETTER_AUTH_URL: string
  /**
   * Reverse proxies that may append the client address. Each entry is an
   * IP address or a CIDR range. Required when `NODE_ENV` is `production`,
   * so preview sets it as well as production. Empty when unset outside
   * production. An invalid entry fails boot and the message omits the
   * value. The owner sets the list per environment. ADR-0072.
   */
  readonly TRUSTED_PROXIES: readonly string[]
  /** Pino level. Production defaults to `info`; anywhere else, `debug`. */
  readonly LOG_LEVEL: LogLevel
  /**
   * Which transport `mailerForApp` may select. Production is `resend`
   * unless a deployment sets `ALLOW_CONSOLE_MAILER=1` and `MAILER=console`
   * (ADR-0037). Preview uses `resend` plus `MAIL_ALLOWLIST` (ADR-0042).
   * Local and test leave this unset unless the operator opts in.
   */
  readonly MAILER: 'resend' | 'console' | undefined
  /**
   * Resend API key. Required in production together with `MAILER=resend`.
   * Omitted when the console mailer is selected. Optional in development
   * and test so `pnpm dev` does not share the daily quota.
   * The name is redacted (`apikey`). ADR-0013, ADR-0037.
   */
  readonly RESEND_API_KEY: string | undefined
  /**
   * Addresses that may reach Resend, lowercased. Unset means the selected
   * transport is unchanged. A set list sends everyone else as the console
   * line. ADR-0042. Required when `DEPLOY_ENV` is `preview`.
   */
  readonly MAIL_ALLOWLIST: readonly string[] | undefined
  /**
   * Which deployment this process is. `preview` and `production` both keep
   * `NODE_ENV=production`; this field is how boot tells them apart.
   * Unset and blank stay unset, and then `MAIL_ALLOWLIST` is optional,
   * the same as an explicit `production`. Any other value fails boot.
   */
  readonly DEPLOY_ENV: 'preview' | 'production' | undefined
  /**
   * Which maps adapter runs. `none` is the default in every environment,
   * so a fresh process never calls the provider. `google` requires the key.
   * ADR-0031.
   */
  readonly MAPS: 'google' | 'none'
  /**
   * Places API key. Required only when `MAPS=google`. The name is redacted
   * (`apikey`). It never reaches the browser.
   */
  readonly MAPS_API_KEY: string | undefined
  /**
   * Maps Embed API key. Optional with either `MAPS` value. A blank value
   * is missing. With `MAPS=none`, or without this key, there is no Embed
   * URL. The value is not copied into an error. ADR-0052.
   */
  readonly MAPS_EMBED_KEY: string | undefined
  /**
   * Which flight-status source runs. Unset or blank is `none`, including
   * in production, so a fresh process never asks. `arrivals-page` reads
   * the public arrivals page. An unknown value fails boot and is not
   * copied into the error. ADR-0070.
   */
  readonly FLIGHT_STATUS: 'none' | 'arrivals-page'
  /**
   * The one IATA code `arrivals-page` covers. Absent when the source is
   * `none`. Never copied into an error.
   */
  readonly FLIGHT_STATUS_AIRPORT: string | undefined
  /**
   * The https address `arrivals-page` reads. Absent when the source is
   * `none`. Never copied into an error.
   */
  readonly FLIGHT_STATUS_PAGE_URL: string | undefined
  /**
   * Sentry or GlitchTip DSN. When unset, the SDK is not initialised and no
   * events are sent. ADR charter observability baseline (#34).
   */
  readonly SENTRY_DSN: string | undefined
  /** Git SHA or release name. Set in deployment; forwarded to Sentry as `release`. */
  readonly SENTRY_RELEASE: string | undefined
  /**
   * Which invoicing adapter runs. `none` is the default in every environment,
   * so a fresh process never calls the current tool. `fake` is the in-process
   * adapter for tests, E2E, and preview. Production refuses `fake`.
   * `current` is the current-tool adapter.
   * Anything other than `none` requires `INVOICING_SECRET_KEY`. ADR-0051, ADR-0043.
   */
  readonly INVOICING: 'none' | 'fake' | 'current'
  /**
   * 32-byte AES-256-GCM key, decoded from base64. Required when `INVOICING`
   * is not `none`. Optional while `INVOICING` is `none`, and still required
   * to store a token. The name is redacted (`secret`). It never reaches the browser.
   */
  readonly INVOICING_SECRET_KEY: Uint8Array | undefined
}

/**
 * App env only. `DATABASE_MIGRATE_URL` is the migrator and is not a field:
 * boot refuses to start when that name is present, so the process cannot
 * open the owner connection by reading its own config. ADR-0043.
 */
const appEnvSchema = z.object({
  DATABASE_URL: z.url(),
  AUTH_DATABASE_URL: z.url(),
  QUEUE_DATABASE_URL: z.url(),
  PLATFORM_DATABASE_URL: z.url(),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.url(),
})

/**
 * Unset or blank means the caller did not choose. Production is `info`
 * so a deployed process stays quiet. Local and test stay on `debug`.
 */
const resendKeySchema = z.string().min(1)

function blankEnv(value: string | undefined): string | undefined {
  if (value === undefined || value === '')
    return undefined
  return value
}

/**
 * A deployment that wants the console transport in production. The flag is
 * the string `1` only. `true`, `yes`, and blank do not opt in, so a
 * production deploy cannot pick up a leftover truthy value. Preview does
 * not set this; it sends through Resend to `MAIL_ALLOWLIST` (ADR-0042).
 */
function consoleMailerAllowed(source: NodeJS.ProcessEnv): boolean {
  return source.ALLOW_CONSOLE_MAILER === '1'
}

/**
 * Unset and blank are unset. `preview` and `production` are the only
 * other values. Zod parses the enum; a failure throws a fixed sentence
 * so the raw value is not written into the boot error.
 */
function parseDeployEnv(source: NodeJS.ProcessEnv): 'preview' | 'production' | undefined {
  const raw = blankEnv(source.DEPLOY_ENV)
  if (raw === undefined)
    return undefined
  const parsed = z.enum(['preview', 'production']).safeParse(raw)
  if (!parsed.success)
    throw new Error('DEPLOY_ENV must be preview, production, or unset.')
  return parsed.data
}

/**
 * Comma-separated proxy addresses or CIDR ranges. Unset and blank are
 * empty outside production. Production, including preview, cannot boot
 * without a list: both run with `NODE_ENV=production` (ADR-0072). A blank
 * entry or a value that is not an IP address or a CIDR range fails boot.
 * The thrown text is fixed so the value is not echoed.
 */
function parseTrustedProxies(source: NodeJS.ProcessEnv): readonly string[] {
  const raw = blankEnv(source.TRUSTED_PROXIES)
  if (raw === undefined) {
    if (source.NODE_ENV === 'production')
      throw new Error('TRUSTED_PROXIES is required when NODE_ENV is production.')
    return []
  }
  const entries = raw.split(',').map(entry => entry.trim())
  const proxyEntry = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()])
  const parsed = z.array(proxyEntry).safeParse(entries)
  if (!parsed.success)
    throw new Error('TRUSTED_PROXIES has a blank or invalid entry.')
  return parsed.data
}

/**
 * Comma-separated emails. Blank and unset leave the transport alone.
 * Each entry is trimmed. A blank entry or a value Zod rejects as an email
 * fails boot. The thrown text is fixed so the value is not echoed.
 */
function parseMailAllowlist(source: NodeJS.ProcessEnv): readonly string[] | undefined {
  const raw = blankEnv(source.MAIL_ALLOWLIST)
  if (raw === undefined)
    return undefined
  const entries = raw.split(',').map(entry => entry.trim())
  const parsed = z.array(z.email()).safeParse(entries)
  if (!parsed.success)
    throw new Error('MAIL_ALLOWLIST has a blank or invalid email.')
  return parsed.data.map(entry => entry.toLowerCase())
}

/**
 * Production cannot boot without `MAILER=resend`, except the console
 * opt-in (ADR-0037). Anywhere else the value is optional: unset means
 * the console mailer in development and the fake mailer in test.
 */
function parseMailer(source: NodeJS.ProcessEnv): 'resend' | 'console' | undefined {
  const raw = blankEnv(source.MAILER)
  if (source.NODE_ENV === 'production') {
    if (consoleMailerAllowed(source) && raw === 'console')
      return 'console'
    return z.literal('resend').parse(raw)
  }
  if (raw === undefined)
    return undefined
  return z.enum(['resend', 'console']).parse(raw)
}

/**
 * Production cannot boot without a key, unless the console mailer was
 * explicitly allowed. Development and test omit it so a local process
 * does not send through the shared Resend quota. A blank value counts
 * as missing.
 */
function parseResendApiKey(
  source: NodeJS.ProcessEnv,
  mailer: 'resend' | 'console' | undefined,
): string | undefined {
  const key = blankEnv(source.RESEND_API_KEY)
  if (source.NODE_ENV === 'production' && mailer !== 'console')
    return resendKeySchema.parse(key)
  if (key === undefined)
    return undefined
  return resendKeySchema.parse(key)
}

/**
 * Unset or blank is `none` in every environment, including production.
 * `google` is the only other value. A typo fails boot.
 */
function parseMaps(source: NodeJS.ProcessEnv): 'google' | 'none' {
  const raw = blankEnv(source.MAPS)
  if (raw === undefined)
    return 'none'
  return z.enum(['google', 'none']).parse(raw)
}

/**
 * Unset or blank is `none` in every environment, including production.
 * `none` asks nothing. `arrivals-page` reads the public page. Zod parses
 * the enum, and a failure throws a fixed sentence so the raw value is not
 * written into the boot error. ADR-0070.
 */
function parseFlightStatus(source: NodeJS.ProcessEnv): 'none' | 'arrivals-page' {
  const raw = blankEnv(source.FLIGHT_STATUS)
  if (raw === undefined)
    return 'none'
  const parsed = z.enum(['none', 'arrivals-page']).safeParse(raw)
  if (!parsed.success)
    throw new Error('FLIGHT_STATUS must be none or arrivals-page.')
  return parsed.data
}

/**
 * Required only for `arrivals-page`. A blank value is missing. Three
 * letters, stored in upper case. The thrown text does not include the value.
 */
function parseFlightStatusAirport(source: NodeJS.ProcessEnv, status: 'none' | 'arrivals-page'): string | undefined {
  if (status !== 'arrivals-page')
    return undefined
  const raw = blankEnv(source.FLIGHT_STATUS_AIRPORT)
  if (raw === undefined)
    throw new Error('FLIGHT_STATUS_AIRPORT is required.')
  const parsed = z.string().regex(/^[a-z]{3}$/i).safeParse(raw)
  if (!parsed.success)
    throw new Error('FLIGHT_STATUS_AIRPORT is invalid.')
  return parsed.data.toUpperCase()
}

/**
 * Required only for `arrivals-page`. https, with no user or password,
 * because the page is public. The thrown text does not include the value.
 */
function parseFlightStatusPageUrl(source: NodeJS.ProcessEnv, status: 'none' | 'arrivals-page'): string | undefined {
  if (status !== 'arrivals-page')
    return undefined
  const raw = blankEnv(source.FLIGHT_STATUS_PAGE_URL)
  if (raw === undefined)
    throw new Error('FLIGHT_STATUS_PAGE_URL is required.')
  const parsed = z.url().refine((value) => {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' && url.username === '' && url.password === ''
    }
    catch {
      return false
    }
  }).safeParse(raw)
  if (!parsed.success)
    throw new Error('FLIGHT_STATUS_PAGE_URL is invalid.')
  return new URL(parsed.data).toString()
}

/**
 * `MAPS=google` cannot boot without a key. A blank value counts as missing.
 * `none` may omit the key. The value is not copied into the error text.
 */
function parseMapsApiKey(source: NodeJS.ProcessEnv, maps: 'google' | 'none'): string | undefined {
  const key = blankEnv(source.MAPS_API_KEY)
  if (maps === 'google')
    return z.string().min(1).parse(key)
  if (key === undefined)
    return undefined
  return z.string().min(1).parse(key)
}

/**
 * Optional in every `MAPS` mode. A blank value counts as missing.
 * A failure throws a fixed sentence, so the key is not written into it.
 */
function parseMapsEmbedKey(source: NodeJS.ProcessEnv): string | undefined {
  const key = blankEnv(source.MAPS_EMBED_KEY)
  if (key === undefined)
    return undefined
  const parsed = z.string().min(1).safeParse(key)
  if (!parsed.success)
    throw new Error('MAPS_EMBED_KEY is invalid.')
  return parsed.data
}

/**
 * Unset or blank is `none` in every environment, including production.
 * `fake` is the in-process adapter. `current` is the current-tool adapter.
 * A typo fails boot and the value is not copied into the error text.
 */
function parseInvoicing(source: NodeJS.ProcessEnv): 'none' | 'fake' | 'current' {
  const raw = blankEnv(source.INVOICING)
  if (raw === undefined)
    return 'none'
  const parsed = z.enum(['none', 'fake', 'current']).safeParse(raw)
  if (!parsed.success)
    throw new Error('INVOICING must be none, fake, current, or unset.')
  return parsed.data
}

/**
 * Base64 of exactly 32 bytes. A blank value is missing. A bad value throws
 * a fixed sentence, so the key is not written into it.
 */
function decodeInvoicingSecretKey(raw: string): Uint8Array {
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.length !== 32 || bytes.toString('base64') !== raw)
    throw new Error('INVOICING_SECRET_KEY is invalid.')
  return new Uint8Array(bytes)
}

/**
 * The key at call time. Boot also stores it on `AppEnv`. A save reads this
 * so a test can set the variable before the request. Production does not
 * change it after start.
 */
export function readInvoicingSecretKey(source: NodeJS.ProcessEnv = process.env): Uint8Array | undefined {
  const raw = blankEnv(source.INVOICING_SECRET_KEY)
  if (raw === undefined)
    return undefined
  return decodeInvoicingSecretKey(raw)
}

/**
 * `INVOICING=current` cannot boot without a key. `none` may omit it.
 */
function parseInvoicingSecretKey(source: NodeJS.ProcessEnv, invoicing: 'none' | 'fake' | 'current'): Uint8Array | undefined {
  const key = readInvoicingSecretKey(source)
  if (invoicing !== 'none' && key === undefined)
    throw new Error('INVOICING_SECRET_KEY is required when INVOICING is not none.')
  return key
}

function parseSentryDsn(source: NodeJS.ProcessEnv): string | undefined {
  const dsn = blankEnv(source.SENTRY_DSN)
  if (dsn === undefined)
    return undefined
  return z.url().parse(dsn)
}

function parseSentryRelease(source: NodeJS.ProcessEnv): string | undefined {
  const release = blankEnv(source.SENTRY_RELEASE)
  if (release === undefined)
    return undefined
  return z.string().min(1).max(200).parse(release)
}

/**
 * Production, including an unset DEPLOY_ENV, cannot boot a fake adapter
 * or an auth URL that uses http. Preview keeps both for the rehearsal.
 * The sentences are fixed, so neither value is written into the error.
 * ADR-0043.
 */
function assertProductionBoot(
  nodeEnv: string | undefined,
  deployEnv: 'preview' | 'production' | undefined,
  invoicing: 'none' | 'fake' | 'current',
  authUrl: string,
): void {
  if (nodeEnv !== 'production' || deployEnv === 'preview')
    return
  if (invoicing === 'fake')
    throw new Error('INVOICING must not be fake when NODE_ENV is production.')
  if (new URL(authUrl).protocol === 'http:')
    throw new Error('BETTER_AUTH_URL must use https when NODE_ENV is production.')
}

/**
 * Any non-blank value is present. Blank is unset, as the other parsers
 * treat it. The thrown text does not include the URL.
 */
function assertMigrateUrlAbsent(source: NodeJS.ProcessEnv): void {
  if (blankEnv(source.DATABASE_MIGRATE_URL) !== undefined)
    throw new Error('DATABASE_MIGRATE_URL must not be set.')
}

function parseLogLevel(source: NodeJS.ProcessEnv): LogLevel {
  const raw = source.LOG_LEVEL
  if (raw === undefined || raw === '')
    return source.NODE_ENV === 'production' ? 'info' : 'debug'
  return z.enum(logLevels).parse(raw)
}

/**
 * The live `NODE_ENV`. Nitro's production build replaces the token
 * `process.env.NODE_ENV` with `"production"`, which would force Secure
 * cookies and the sign-in limit on an http preview of the built server.
 * Bracket access keeps the process value, so Playwright can start that
 * server with `NODE_ENV=test`.
 */
export function nodeEnv(): string | undefined {
  // Bracket access: Nitro replaces the token `process.env.NODE_ENV` only.
  // eslint-disable-next-line dot-notation
  return process.env['NODE_ENV']
}

/** Parse one source. Boot uses `loadAppEnv`, which caches this. */
export function parseAppEnv(source: NodeJS.ProcessEnv): AppEnv {
  // Before the other parsers, so a migrator URL is the boot error even
  // when a second setting is also wrong. ADR-0043.
  assertMigrateUrlAbsent(source)
  const MAPS = parseMaps(source)
  const flightStatus = parseFlightStatus(source)
  const INVOICING = parseInvoicing(source)
  const MAILER = parseMailer(source)
  const DEPLOY_ENV = parseDeployEnv(source)
  const MAIL_ALLOWLIST = parseMailAllowlist(source)
  // Preview cannot fall through to an open Resend path (ADR-0043).
  // Production and an unset deploy still boot without the list (ADR-0037, ADR-0042).
  if (DEPLOY_ENV === 'preview' && MAIL_ALLOWLIST === undefined)
    throw new Error('MAIL_ALLOWLIST is required when DEPLOY_ENV is preview.')
  // After the mail checks, so a preview that forgot the allowlist still
  // reports that, and a production process that forgot the mailer still
  // reports that. The proxy list is its own boot failure (ADR-0072).
  const TRUSTED_PROXIES = parseTrustedProxies(source)
  const parsed = appEnvSchema.parse({
    DATABASE_URL: source.DATABASE_URL,
    AUTH_DATABASE_URL: source.AUTH_DATABASE_URL,
    QUEUE_DATABASE_URL: source.QUEUE_DATABASE_URL,
    PLATFORM_DATABASE_URL: source.PLATFORM_DATABASE_URL,
    BETTER_AUTH_SECRET: source.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: source.BETTER_AUTH_URL,
  })
  // After the mail and proxy checks, so those failures keep their messages.
  assertProductionBoot(source.NODE_ENV, DEPLOY_ENV, INVOICING, parsed.BETTER_AUTH_URL)
  return {
    ...parsed,
    LOG_LEVEL: parseLogLevel(source),
    MAILER,
    RESEND_API_KEY: parseResendApiKey(source, MAILER),
    MAIL_ALLOWLIST,
    DEPLOY_ENV,
    MAPS,
    MAPS_API_KEY: parseMapsApiKey(source, MAPS),
    MAPS_EMBED_KEY: parseMapsEmbedKey(source),
    FLIGHT_STATUS: flightStatus,
    FLIGHT_STATUS_AIRPORT: parseFlightStatusAirport(source, flightStatus),
    FLIGHT_STATUS_PAGE_URL: parseFlightStatusPageUrl(source, flightStatus),
    INVOICING,
    INVOICING_SECRET_KEY: parseInvoicingSecretKey(source, INVOICING),
    SENTRY_DSN: parseSentryDsn(source),
    SENTRY_RELEASE: parseSentryRelease(source),
    TRUSTED_PROXIES,
  }
}

let cached: AppEnv | undefined

/**
 * The process environment, parsed on the first call and reused after that.
 * A second call does not read `process.env` again, so a later mutation
 * cannot swap the runtime role out from under a running process.
 */
export function loadAppEnv(): AppEnv {
  cached ??= parseAppEnv(process.env)
  return cached
}

/**
 * The runtime-role probe. Boot and readiness both use it. The adapter
 * stays behind this import so the kernel entry does not name the driver.
 */
async function loadRuntimeRoleCheck(): Promise<(env: AppEnv) => Promise<void>> {
  const { assertRuntimeRoles } = await import('./infrastructure')
  return assertRuntimeRoles
}

async function loadAppliedMigrationCount(): Promise<(connectionString: string) => Promise<number>> {
  const { countAppliedMigrations } = await import('./infrastructure')
  return countAppliedMigrations
}

/**
 * Parse once, then refuse to start if the app, auth, queue, or platform
 * role is over-privileged. The privilege query lives in the adapter.
 */
export async function boot(): Promise<AppEnv> {
  const env = loadAppEnv()
  configureLogger(env.LOG_LEVEL)
  const assertRuntimeRoles = await loadRuntimeRoleCheck()
  await assertRuntimeRoles(env)
  return env
}

/**
 * Readiness, as opposed to boot. Boot stops the process. This answers one
 * HTTP check, including after the database has gone away. The same role
 * probe is used, so a URL that drifted onto the migrator still fails.
 * After the roles pass, the applied migration count must not sit behind
 * the journal this build shipped.
 */
export async function assertReady(env: AppEnv = loadAppEnv()): Promise<void> {
  const assertRuntimeRoles = await loadRuntimeRoleCheck()
  await guardReadiness(() => assertRuntimeRoles(env))
  const countAppliedMigrations = await loadAppliedMigrationCount()
  let applied = 0
  await guardReadiness(async () => {
    applied = await countAppliedMigrations(env.DATABASE_URL)
  })
  assertMigrationCounts(applied, bundledMigrationCount)
}

/**
 * Minted by the kernel for one call. The queue copies `tenantId` onto the
 * job. Callers do not pass a tenant id of their own.
 */
export interface TenantContext {
  readonly tenantId: string
}

/**
 * The caller's open transaction, or the one the worker opened.
 * `execute` takes `any` so this port can accept a Drizzle transaction
 * without importing Drizzle. The adapter is what actually calls it.
 */
export interface TenantTransaction {
  execute: (query: any) => Promise<unknown>
}

/**
 * One tenant session: `app.tenant_id` for this transaction, and `tenant_id`
 * on log lines inside `run`. The caller passes the kernel's `TenantContext`,
 * not a raw id. The SQL lives in the adapter.
 */
export async function openTenantSession<T>(
  transaction: TenantTransaction,
  context: TenantContext,
  run: () => Promise<T>,
): Promise<T> {
  const { openTenantSession: open } = await import('./infrastructure')
  return open(transaction, context, run)
}

/** A job as the worker hands it to the handler. `data` is the caller's payload. */
export interface QueuedJob {
  readonly id: string
  readonly name: string
  readonly tenantId: string
  readonly data: unknown
}

export interface JobHandlerScope {
  /** App-role transaction with `app.tenant_id` set from the job. */
  readonly transaction: TenantTransaction
}

/** A recurring job. It is not one Tenant, and it carries no request id. */
export interface ScheduledJob {
  readonly id: string
  readonly name: string
  readonly data: unknown
}

export interface JobQueue {
  /**
   * Insert one job in `transaction`. A rollback of that transaction
   * removes the job. The tenant is `context.tenantId`, not a field of `data`.
   * The current request id, when one is open, is stored beside `tenantId`.
   * `startAfter` is the instant the worker may take the job. Without it, the job is due now.
   */
  enqueue: (
    context: TenantContext,
    transaction: TenantTransaction,
    name: string,
    data: unknown,
    options?: { readonly startAfter?: Date },
  ) => Promise<void>

  /**
   * Claim one waiting job and run `handle` inside a new tenant transaction.
   * The envelope's request id is restored before that session opens.
   * Null when the queue has nothing to take.
   */
  handleNext: (
    name: string,
    handle: (job: QueuedJob, scope: JobHandlerScope) => Promise<void>,
  ) => Promise<QueuedJob | null>

  /**
   * Recurring send on this same queue. No tenant and no request exist
   * at schedule time, so nothing is invented onto the stored payload.
   */
  schedule: (name: string, cron: string, data: unknown) => Promise<void>

  /**
   * Worker for `schedule`. No tenant session is opened.
   * `publish` enqueues one tenant job through the envelope path.
   */
  workScheduled: (
    name: string,
    handle: (
      job: ScheduledJob,
      publish: (tenantId: string, name: string, data: unknown) => Promise<void>,
    ) => Promise<void>,
  ) => Promise<void>

  /**
   * Worker for jobs from `enqueue` and `publish`. Restores the envelope's
   * request id, then opens the tenant session, then runs `handle`.
   */
  work: (
    name: string,
    handle: (job: QueuedJob, scope: JobHandlerScope) => Promise<void>,
  ) => Promise<void>

  /**
   * Worker that commits each `step` on its own. The handler calls the port
   * between steps, so no tenant transaction stays open across that call.
   */
  workInSteps?: (
    name: string,
    handle: (
      job: QueuedJob,
      step: <T>(run: (transaction: TenantTransaction) => Promise<T>) => Promise<T>,
    ) => Promise<void>,
  ) => Promise<void>

  close: () => Promise<void>
}
