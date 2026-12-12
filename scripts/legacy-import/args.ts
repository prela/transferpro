import { resolve, sep } from 'node:path'
import process from 'node:process'
import { z } from 'zod'
import { legacyImportCheckoutRoot } from './work-directory'

/**
 * Arguments for `pnpm legacy:import`. The password and the passphrase are
 * not arguments: the command reads them from the terminal. A secret flag
 * is refused before its value is kept, so the message cannot repeat it.
 * No other message repeats a value either.
 *
 * Part 1 and the report live in the record directory, which has to be
 * outside the checkout (ADR-0067). A path inside it is refused.
 */
export const LEGACY_IMPORT_MODES = ['list', 'check', 'import', 'invent', 'add', 'close'] as const

export type LegacyImportModeName = (typeof LEGACY_IMPORT_MODES)[number]

export interface LegacyImportArgs {
  readonly mode: LegacyImportModeName
  readonly tenantId?: string
  readonly server?: string
  /** The archive this run opens. Invent reads this one and does not change it. */
  readonly archive?: string
  /**
   * Invent writes the invented export into this archive, the rehearsal's
   * own set. Every other mode leaves it unset.
   */
  readonly rehearsalArchive?: string
  /** Add encrypts this file into the archive and does not delete it. */
  readonly file?: string
  readonly recordDirectory?: string
  /**
   * List and invent read this file. It stays outside the checkout.
   * Check and import do not take it: they use the IATA code that list
   * stored on the Location plan.
   */
  readonly airports?: string
}

export class LegacyImportArgsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LegacyImportArgsError'
  }
}

const USAGE = [
  'pnpm legacy:import <list|check|import|invent|add|close> [--tenant <id>] [--server <url>] [--archive <path>] [--rehearsal-archive <path>] [--file <path>] [--record <directory>] [--airports <path>]',
  'The password and the passphrase are read from the prompt. They are never arguments.',
  'The server is HTTPS, or localhost. The record directory is outside the checkout.',
].join('\n')

const FLAGS = ['tenant', 'server', 'archive', 'rehearsal-archive', 'file', 'record', 'airports'] as const

const argsSchema = z.object({
  mode: z.enum(LEGACY_IMPORT_MODES),
  tenantId: z.uuid().optional(),
  server: z.url().optional(),
  archive: z.string().min(1).optional(),
  rehearsalArchive: z.string().min(1).optional(),
  file: z.string().min(1).optional(),
  recordDirectory: z.string().min(1).optional(),
  airports: z.string().min(1).optional(),
})

/**
 * Parse argv after the command name.
 */
export function parseLegacyImportArgs(argv: readonly string[]): LegacyImportArgs {
  const positionals: string[] = []
  const values = new Map<string, string>()

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? ''
    if (arg === '--')
      continue
    if (!arg.startsWith('--')) {
      positionals.push(arg)
      continue
    }

    const equals = arg.indexOf('=')
    const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals)
    if (name === 'password' || name === 'admin-password')
      throw new LegacyImportArgsError('Password must not be passed as an argument.')
    if (name === 'passphrase')
      throw new LegacyImportArgsError('A passphrase must not be passed as an argument.')
    if (!FLAGS.includes(name as typeof FLAGS[number]))
      throw new LegacyImportArgsError(`Unknown argument --${name}.`)
    if (values.has(name))
      throw new LegacyImportArgsError(`Repeated argument --${name}.`)

    const inline = equals === -1 ? undefined : arg.slice(equals + 1)
    const next = argv[index + 1]
    const value = inline ?? next
    if (value === undefined || (inline === undefined && value.startsWith('--')))
      throw new LegacyImportArgsError(`Missing value for --${name}.`)
    if (inline === undefined)
      index++
    values.set(name, value)
  }

  if (positionals.length === 0)
    throw new LegacyImportArgsError(`Usage: ${USAGE}`)
  if (positionals.length > 1)
    throw new LegacyImportArgsError('Unexpected argument.')

  const mode = positionals[0]
  if (!isMode(mode))
    throw new LegacyImportArgsError('Unknown mode.')

  const parsed = argsSchema.safeParse({
    mode,
    tenantId: values.get('tenant'),
    server: values.get('server'),
    archive: values.get('archive'),
    rehearsalArchive: values.get('rehearsal-archive'),
    file: values.get('file'),
    recordDirectory: values.get('record'),
    airports: values.get('airports'),
  })
  if (!parsed.success)
    throw new LegacyImportArgsError(invalidArgumentMessage(parsed.error.issues[0]?.path[0]))

  if (parsed.data.server !== undefined && serverCarriesSecret(parsed.data.server))
    throw new LegacyImportArgsError('The server address must not include a password.')
  if (parsed.data.server !== undefined && !serverIsAllowed(parsed.data.server))
    throw new LegacyImportArgsError('The server address must be HTTPS, or localhost.')
  if (parsed.data.recordDirectory !== undefined && isInsideCheckout(parsed.data.recordDirectory))
    throw new LegacyImportArgsError('The record directory must be outside the checkout.')
  // The archive is the one encrypted copy (ADR-0067). A path inside the
  // checkout would put that copy where a commit could take it.
  if (parsed.data.archive !== undefined && isInsideCheckout(parsed.data.archive))
    throw new LegacyImportArgsError('The archive path must be outside the checkout.')
  if (parsed.data.rehearsalArchive !== undefined && isInsideCheckout(parsed.data.rehearsalArchive))
    throw new LegacyImportArgsError('The archive path must be outside the checkout.')
  if (parsed.data.mode === 'add' && (parsed.data.archive === undefined || parsed.data.file === undefined))
    throw new LegacyImportArgsError('Add needs an archive and a file.')
  if (parsed.data.mode === 'close' && parsed.data.archive === undefined)
    throw new LegacyImportArgsError('Close needs an archive.')
  // Invent is the only mode that sees both archives. Every other mode
  // opens one set, so a rehearsal run cannot also open the real one.
  if (parsed.data.mode === 'invent') {
    if (parsed.data.archive === undefined || parsed.data.rehearsalArchive === undefined)
      throw new LegacyImportArgsError('Invent needs an archive and a rehearsal archive.')
    if (sameArchive(parsed.data.archive, parsed.data.rehearsalArchive))
      throw new LegacyImportArgsError('Invent reads one archive and writes a different one.')
  }
  else if (parsed.data.rehearsalArchive !== undefined) {
    throw new LegacyImportArgsError('Only invent opens a rehearsal archive.')
  }

  // The spellings are configuration, not a constant in this repo. Check
  // and import use the IATA code that list stored on the Location plan.
  if (parsed.data.mode === 'list' || parsed.data.mode === 'invent') {
    if (parsed.data.airports === undefined)
      throw new LegacyImportArgsError('List and invent need an airports file.')
    if (isInsideCheckout(parsed.data.airports))
      throw new LegacyImportArgsError('The airports file must be outside the checkout.')
  }
  else if (parsed.data.airports !== undefined) {
    throw new LegacyImportArgsError('Only list and invent read an airports file.')
  }

  return parsed.data
}

function sameArchive(left: string, right: string): boolean {
  return resolve(process.cwd(), left) === resolve(process.cwd(), right)
}

function isMode(value: string | undefined): value is LegacyImportModeName {
  return (LEGACY_IMPORT_MODES as readonly string[]).includes(value ?? '')
}

/**
 * A fixed sentence. The bad value stays out of it.
 */
function invalidArgumentMessage(path: PropertyKey | undefined): string {
  if (path === 'tenantId')
    return 'The tenant id is not valid.'
  if (path === 'server')
    return 'The server address is not valid.'
  if (path === 'archive' || path === 'rehearsalArchive')
    return 'The archive path is not valid.'
  if (path === 'file')
    return 'The file path is not valid.'
  if (path === 'recordDirectory')
    return 'The record directory is not valid.'
  if (path === 'airports')
    return 'The airports file is not valid.'
  return `Usage: ${USAGE}`
}

/**
 * HTTPS, or HTTP on localhost only. The transport ticket relies on this
 * so it does not grow the parser. The address itself is not repeated.
 */
function serverCarriesSecret(server: string): boolean {
  const url = new URL(server)
  return url.username !== '' || url.password !== ''
}

function serverIsAllowed(server: string): boolean {
  const url = new URL(server)
  if (url.username !== '' || url.password !== '')
    return false
  if (url.protocol === 'https:')
    return true
  if (url.protocol !== 'http:')
    return false
  const host = url.hostname
  // Node reports an IPv6 hostname with the brackets still on it.
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
}

/**
 * True when the path is the checkout or a path inside it.
 * The path is resolved from the working directory, because that is what
 * a relative argument means. It is compared with the checkout that holds
 * this script, not with the working directory itself. `..` is resolved
 * first, so a path that climbs out and back in is still inside.
 */
export function isInsideCheckout(path: string): boolean {
  const root = legacyImportCheckoutRoot()
  const target = resolve(process.cwd(), path)
  return target === root || target.startsWith(`${root}${sep}`)
}
