import type { Writable } from 'node:stream'
import type { ClientPartnerPlan, Part2, PlannedClient, PlannedLocation, PlannedPartner, ProvenanceRecord, StagingStore } from './ports'
import type { ReportLine } from './report'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import process from 'node:process'
import { z } from 'zod'
import { CLIENT_KINDS } from '../../shared/index'
import { archiveMessages, LegacyImportArchiveError } from './archive-error'
import { isInsideCheckout, LegacyImportArgsError } from './args'
import { csvFileName, csvPackSidecars } from './csv-export'
import { EXPORT_ROW_COUNTS_FILE } from './export-row-counts'
import { legacySheetNames } from './export-shape'
import { emptyClientPartnerPlan } from './ports'
import { parseReportLine, recordTypes } from './report'
import { legacyImportWorkDirectory } from './work-directory'

/**
 * The real staging store (ADR-0067). Part 2 is one GnuPG symmetric archive,
 * the same cipher flags as the backup script. Part 1 stays outside it, in
 * the directory the operator names, because it has no personal data and is
 * kept after the archive is deleted.
 *
 * Plain text exists only in the work directory, and only while a run is
 * open. Closing encrypts a new archive, decrypts that new archive to prove
 * it, and only then replaces the old file and removes the work directory.
 * A read that writes nothing does not replace the archive: GnuPG's salt
 * would change the bytes, and a rehearsal must be able to read the real
 * archive and leave it untouched.
 *
 * The passphrase is passed on file descriptor 3 (`--passphrase-fd`), never
 * on the command line and never in the environment. `--no-symkey-cache`
 * stops a later wrong passphrase from succeeding on a cached key.
 */

export const PART1_FILE_NAME = 'part-1.json'

const BUNDLE_MAGIC = Buffer.from('TPSTG1\n', 'utf8')
/** One spreadsheet export fits. A longer blob is refused rather than held. */
const MAX_FILE_BYTES = 512 * 1024 * 1024

export interface ArchiveStore extends StagingStore {
  /**
   * Copy these bytes into the archive under this file name.
   * The original path is not opened here, and it is never deleted.
   */
  addFile: (name: string, bytes: Uint8Array) => Promise<void>
}

export interface ArchiveRun<T> {
  readonly ok: true
  readonly value: T
}

export interface ArchiveRejected {
  readonly ok: false
  readonly line: ReportLine
}

/**
 * The file name stored in the archive. Only the base name is kept, so a
 * path in the argument cannot write outside the work directory.
 */
export function archiveFileName(filePath: string): string | null {
  const name = basename(filePath)
  return singleSegment(name)
}

export function leftoverWorkDirectory(): boolean {
  return existsSync(legacyImportWorkDirectory())
}

export function leftoverWorkDirectoryStop(): ReportLine {
  return parseReportLine({
    class: 'stop',
    reason: 'leftover-work-directory',
    record: 'archive',
  })
}

export function passphraseRejectedStop(): ReportLine {
  return parseReportLine({
    class: 'stop',
    reason: 'passphrase-rejected',
    record: 'archive',
  })
}

/**
 * Open the archive, run `body`, then close it. Closing runs on success,
 * when `body` throws, and on SIGINT or SIGTERM. A leftover work directory
 * stops the run before `body`, and it is not deleted.
 */
export async function withArchive<T>(input: {
  readonly archivePath: string
  readonly passphrase: string
  readonly recordDirectory?: string
  /** When the archive file is absent, start an empty one instead of stopping. */
  readonly create?: boolean
  readonly body: (store: ArchiveStore) => Promise<T>
}): Promise<ArchiveRun<T> | ArchiveRejected> {
  if (leftoverWorkDirectory())
    return { ok: false, line: leftoverWorkDirectoryStop() }

  // 077 so a file created before an explicit chmod is already private.
  process.umask(0o077)
  const archiveExists = existsSync(input.archivePath)
  if (!archiveExists && input.create !== true)
    throw new LegacyImportArchiveError(archiveMessages.archiveMissing)

  const work = legacyImportWorkDirectory()
  try {
    await mkdir(work, { mode: 0o700 })
  }
  catch {
    // Another run won the race, or a crash left the directory between the
    // check above and this create. Leave it for the close command.
    if (existsSync(work))
      return { ok: false, line: leftoverWorkDirectoryStop() }
    throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
  }
  await chmod(work, 0o700)

  const gnupgHome = join(work, 'gnupg')
  const content = join(work, 'content')
  await mkdir(gnupgHome, { mode: 0o700 })
  await chmod(gnupgHome, 0o700)

  try {
    if (archiveExists) {
      const bundlePath = join(work, 'opened-bundle')
      const decrypted = await decryptTo(input.archivePath, bundlePath, input.passphrase, gnupgHome)
      if (decrypted === 'rejected') {
        await rm(work, { recursive: true, force: true })
        return { ok: false, line: passphraseRejectedStop() }
      }
      if (decrypted !== 'ok') {
        await rm(work, { recursive: true, force: true })
        throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
      }
      const files = filesFromBundle(await readFile(bundlePath))
      await writeTree(content, files)
      await rm(bundlePath, { force: true })
    }
    else {
      await mkdir(content, { mode: 0o700 })
      await chmod(content, 0o700)
    }
    // `ready` means the plaintext is a complete copy. Close must not
    // replace the archive with a tree that a crash cut short.
    await markOpenReady()
  }
  catch (error) {
    await rm(work, { recursive: true, force: true })
    throw error
  }

  const state = { dirty: false }
  const store = createStore(content, input.recordDirectory, state)
  let closing: Promise<void> | undefined
  function closeOnce(): Promise<void> {
    closing ??= finishSession(input.archivePath, input.passphrase, gnupgHome, content, state)
    return closing
  }

  const onSignal = (signal: NodeJS.Signals) => {
    const code = signal === 'SIGINT' ? 130 : 143
    void closeOnce().then(() => {
      process.exit(code)
    }, () => {
      process.exit(1)
    })
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  try {
    let value: T
    try {
      value = await input.body(store)
    }
    catch (error) {
      await closeOnce()
      throw error
    }
    await closeOnce()
    return { ok: true, value }
  }
  finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }
}

/**
 * Finish a work directory a crash left behind. The operator asked for this,
 * so the directory may be removed. When it holds files, they are encrypted
 * over the archive only after the passphrase decrypts the archive that is
 * already there. An empty directory is removed and the archive is not rewritten.
 */
export async function closeLeftoverWorkDirectory(input: {
  readonly archivePath: string
  readonly passphrase: string
}): Promise<{ readonly ok: true } | ArchiveRejected> {
  const work = legacyImportWorkDirectory()
  if (!existsSync(work))
    return { ok: true }

  process.umask(0o077)
  const gnupgHome = join(work, 'gnupg')
  await mkdir(gnupgHome, { recursive: true, mode: 0o700 })
  await chmod(gnupgHome, 0o700)
  await chmod(work, 0o700)

  if (existsSync(input.archivePath)) {
    const check = join(work, 'passphrase-check.bin')
    let decrypted: DecryptResult = 'unreadable'
    try {
      decrypted = await decryptTo(input.archivePath, check, input.passphrase, gnupgHome)
    }
    finally {
      // The check file is the old archive in plain text. It is not part of
      // the leftover, and a wrong passphrase must not leave it behind.
      await rm(check, { force: true })
    }
    if (decrypted === 'rejected')
      return { ok: false, line: passphraseRejectedStop() }
    if (decrypted !== 'ok')
      throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
  }

  // An open that died before the plaintext was complete is not newer than
  // the archive. Drop it. Replacing would lose files that exist only in
  // the archive.
  if (!openIsReady()) {
    await rm(work, { recursive: true, force: true })
    return { ok: true }
  }

  const content = join(work, 'content')
  const files = await listFiles(content)
  if (files.size === 0) {
    await rm(work, { recursive: true, force: true })
    return { ok: true }
  }
  await replaceArchive(input.archivePath, input.passphrase, gnupgHome, files)
  await rm(work, { recursive: true, force: true })
  return { ok: true }
}

/**
 * A read that wrote nothing does not build a new archive. GnuPG's salt
 * would change the bytes, and a rehearsal has to leave the real archive
 * untouched (ADR-0067). A run that did write, including one that then
 * throws or is interrupted, encrypts and replaces.
 */
async function finishSession(
  archivePath: string,
  passphrase: string,
  gnupgHome: string,
  content: string,
  state: { dirty: boolean },
): Promise<void> {
  const work = legacyImportWorkDirectory()
  if (state.dirty) {
    const files = await listFiles(content)
    if (files.size > 0)
      await replaceArchive(archivePath, passphrase, gnupgHome, files)
  }
  await rm(work, { recursive: true, force: true })
}

async function replaceArchive(
  archivePath: string,
  passphrase: string,
  gnupgHome: string,
  files: Map<string, Buffer>,
): Promise<void> {
  const work = legacyImportWorkDirectory()
  const bundlePath = join(work, 'bundle')
  const next = `${archivePath}.new`
  await writeFile(bundlePath, bundleOf(files), { mode: 0o600 })
  await chmod(bundlePath, 0o600)
  await rm(next, { force: true })
  try {
    await runGpg(gnupgHome, passphrase, [
      '--cipher-algo',
      'AES256',
      '--symmetric',
      '--output',
      next,
      bundlePath,
    ])
    await chmod(next, 0o600)
    const verifiedPath = join(work, 'verified-bundle')
    await runGpg(gnupgHome, passphrase, [
      '--decrypt',
      '--output',
      verifiedPath,
      next,
    ])
    const verified = filesFromBundle(await readFile(verifiedPath))
    await rm(verifiedPath, { force: true })
    if (!sameFiles(files, verified))
      throw new LegacyImportArchiveError(archiveMessages.couldNotClose)
    await rename(next, archivePath)
    await chmod(archivePath, 0o600)
  }
  catch (error) {
    await rm(next, { force: true })
    if (error instanceof LegacyImportArchiveError)
      throw error
    throw new LegacyImportArchiveError(archiveMessages.couldNotClose)
  }
}

function createStore(
  contentDir: string,
  recordDirectory: string | undefined,
  state: { dirty: boolean },
): ArchiveStore {
  return {
    async readPart1() {
      return readPart1(recordDirectory)
    },
    async writePart1(records) {
      await writePart1(recordDirectory, records)
    },
    async readPart2() {
      return readPart2(contentDir)
    },
    async writePart2(part2) {
      await writePart2(contentDir, part2, state)
    },
    async addFile(name, bytes) {
      if (singleSegment(name) === null)
        throw new LegacyImportArchiveError(archiveMessages.fileInvalid)
      state.dirty = true
      const directory = join(contentDir, 'added')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await chmod(directory, 0o700)
      const target = join(directory, name)
      await writeFile(target, bytes, { mode: 0o600 })
      await chmod(target, 0o600)
    },
  }
}

const part1Schema = z.array(z.strictObject({
  transferproId: z.uuid(),
  record: z.enum(recordTypes),
  priceZone: z.string(),
  importedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}))

const part2FileSchema = z.strictObject({
  target: z.strictObject({
    tenantId: z.string(),
    server: z.string(),
  }).nullable(),
  map: z.array(z.strictObject({
    record: z.enum(recordTypes),
    transferproId: z.string(),
    sourceKey: z.string(),
  })),
  hostContacts: z.array(z.strictObject({
    locationId: z.string(),
    person: z.string(),
    role: z.string(),
    link: z.string(),
  })),
  businessPartnerContacts: z.array(z.strictObject({
    sourceKey: z.string(),
    phone: z.string(),
    billingEmail: z.string(),
    operationalEmail: z.string(),
    paymentTerm: z.string(),
  })),
  locationPlan: z.strictObject({
    airportIata: z.string().nullable(),
    locations: z.array(z.strictObject({
      name: z.string(),
      kind: z.enum(['hotel', 'address']),
      address: z.string().nullable(),
      priceZone: z.string(),
    })),
  }),
  /**
   * Absent on an archive written before the business-partner list.
   * Those runs had no Client or Partner plan, so a missing key is an empty one.
   */
  clientPartnerPlan: z.strictObject({
    clients: z.array(z.strictObject({
      rowId: z.number().int().positive(),
      name: z.string(),
      kind: z.enum(CLIENT_KINDS),
      billing: z.strictObject({
        legalName: z.string(),
        country: z.literal('HR'),
        oib: z.string(),
        vatId: z.null(),
        address: z.string(),
        guestNameOnInvoice: z.literal(false),
      }).nullable(),
      note: z.string().nullable(),
    })),
    partners: z.array(z.strictObject({
      rowId: z.number().int().positive(),
      name: z.string(),
      phone: z.string().nullable(),
      email: z.string().nullable(),
      note: z.string().nullable(),
    })),
  }).optional(),
  reviewLists: z.array(z.strictObject({
    name: z.string(),
  })),
  hasExport: z.boolean(),
})

async function readPart1(recordDirectory: string | undefined): Promise<readonly ProvenanceRecord[]> {
  const target = part1Path(recordDirectory)
  if (!existsSync(target))
    return []
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(target, 'utf8')) as unknown
  }
  catch {
    throw new LegacyImportArchiveError(archiveMessages.recordInvalid)
  }
  const parsed = part1Schema.safeParse(raw)
  if (!parsed.success)
    throw new LegacyImportArchiveError(archiveMessages.recordInvalid)
  return parsed.data
}

async function writePart1(
  recordDirectory: string | undefined,
  records: readonly ProvenanceRecord[],
): Promise<void> {
  if (recordDirectory === undefined)
    throw new LegacyImportArchiveError(archiveMessages.recordDirectoryInvalid)
  if (isInsideCheckout(recordDirectory))
    throw new LegacyImportArgsError('The record directory must be outside the checkout.')
  const parsed = part1Schema.safeParse(records)
  if (!parsed.success)
    throw new LegacyImportArchiveError(archiveMessages.recordInvalid)
  await mkdir(recordDirectory, { recursive: true, mode: 0o700 })
  const target = join(recordDirectory, PART1_FILE_NAME)
  const temporary = `${target}.new`
  const body = `${JSON.stringify(parsed.data.map(part1Record), null, 2)}\n`
  await writeFile(temporary, body, { mode: 0o600 })
  await chmod(temporary, 0o600)
  await rename(temporary, target)
  await chmod(target, 0o600)
}

function part1Path(recordDirectory: string | undefined): string {
  if (recordDirectory === undefined)
    throw new LegacyImportArchiveError(archiveMessages.recordDirectoryInvalid)
  if (isInsideCheckout(recordDirectory))
    throw new LegacyImportArgsError('The record directory must be outside the checkout.')
  return join(recordDirectory, PART1_FILE_NAME)
}

function part1Record(record: ProvenanceRecord): ProvenanceRecord {
  return {
    transferproId: record.transferproId,
    record: record.record,
    priceZone: record.priceZone,
    importedOn: record.importedOn,
  }
}

async function readPart2(contentDir: string): Promise<Part2> {
  const documentPath = join(contentDir, 'part2.json')
  if (!existsSync(documentPath))
    return blankPart2()
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(documentPath, 'utf8')) as unknown
  }
  catch {
    throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
  }
  const parsed = part2FileSchema.safeParse(raw)
  if (!parsed.success)
    throw new LegacyImportArchiveError(archiveMessages.couldNotRead)

  const reviewLists: { name: string, bytes: Uint8Array }[] = []
  for (const list of parsed.data.reviewLists) {
    if (singleSegment(list.name) === null)
      throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
    reviewLists.push({
      name: list.name,
      bytes: await readFile(join(contentDir, 'review-lists', list.name)),
    })
  }

  let exportBytes: Uint8Array | null = null
  if (parsed.data.hasExport)
    exportBytes = await readFile(join(contentDir, 'export.bin'))

  return {
    target: parsed.data.target,
    map: parsed.data.map,
    hostContacts: parsed.data.hostContacts,
    businessPartnerContacts: parsed.data.businessPartnerContacts,
    reviewLists,
    exportBytes,
    locationPlan: {
      airportIata: parsed.data.locationPlan.airportIata,
      locations: parsed.data.locationPlan.locations.map(locationRecord),
    },
    clientPartnerPlan: parsed.data.clientPartnerPlan === undefined
      ? emptyClientPartnerPlan()
      : clientPartnerRecord(parsed.data.clientPartnerPlan),
  }
}

async function writePart2(
  contentDir: string,
  part2: Part2,
  state: { dirty: boolean },
): Promise<void> {
  for (const list of part2.reviewLists) {
    if (singleSegment(list.name) === null)
      throw new LegacyImportArchiveError(archiveMessages.couldNotClose)
  }
  state.dirty = true
  const document = {
    target: part2.target === null
      ? null
      : { tenantId: part2.target.tenantId, server: part2.target.server },
    map: part2.map.map(row => ({
      record: row.record,
      transferproId: row.transferproId,
      sourceKey: row.sourceKey,
    })),
    hostContacts: part2.hostContacts.map(contact => ({
      locationId: contact.locationId,
      person: contact.person,
      role: contact.role,
      link: contact.link,
    })),
    businessPartnerContacts: part2.businessPartnerContacts.map(contact => ({
      sourceKey: contact.sourceKey,
      phone: contact.phone,
      billingEmail: contact.billingEmail,
      operationalEmail: contact.operationalEmail,
      paymentTerm: contact.paymentTerm,
    })),
    locationPlan: {
      airportIata: part2.locationPlan.airportIata,
      locations: part2.locationPlan.locations.map(locationRecord),
    },
    clientPartnerPlan: clientPartnerRecord(part2.clientPartnerPlan),
    reviewLists: part2.reviewLists.map(list => ({ name: list.name })),
    hasExport: part2.exportBytes !== null,
  }
  const documentPath = join(contentDir, 'part2.json')
  await writeFile(documentPath, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
  await chmod(documentPath, 0o600)

  const listsDir = join(contentDir, 'review-lists')
  await rm(listsDir, { recursive: true, force: true })
  await mkdir(listsDir, { mode: 0o700 })
  await chmod(listsDir, 0o700)
  for (const list of part2.reviewLists) {
    const target = join(listsDir, list.name)
    await writeFile(target, list.bytes, { mode: 0o600 })
    await chmod(target, 0o600)
  }

  const exportPath = join(contentDir, 'export.bin')
  if (part2.exportBytes === null) {
    await rm(exportPath, { force: true })
  }
  else {
    await writeFile(exportPath, part2.exportBytes, { mode: 0o600 })
    await chmod(exportPath, 0o600)
  }
  // A CSV pack is the invented export. The sheet files and the row-count
  // file are the names the staging set already uses. A workbook has neither.
  await writeCsvSidecars(contentDir, part2.exportBytes)
}

const csvSidecarNames = [
  EXPORT_ROW_COUNTS_FILE,
  ...legacySheetNames.map(name => csvFileName(name)),
]

async function writeCsvSidecars(contentDir: string, exportBytes: Uint8Array | null): Promise<void> {
  for (const name of csvSidecarNames)
    await rm(join(contentDir, name), { force: true })
  if (exportBytes === null)
    return
  const files = csvPackSidecars(exportBytes)
  if (files === null)
    return
  for (const [name, bytes] of files) {
    if (singleSegment(name) === null)
      throw new LegacyImportArchiveError(archiveMessages.couldNotClose)
    const target = join(contentDir, name)
    await writeFile(target, bytes, { mode: 0o600 })
    await chmod(target, 0o600)
  }
}

function clientPartnerRecord(plan: ClientPartnerPlan): ClientPartnerPlan {
  return {
    clients: plan.clients.map(clientRecord),
    partners: plan.partners.map(partnerRecord),
  }
}

function clientRecord(client: PlannedClient): PlannedClient {
  return {
    rowId: client.rowId,
    name: client.name,
    kind: client.kind,
    billing: client.billing === null
      ? null
      : {
          legalName: client.billing.legalName,
          country: client.billing.country,
          oib: client.billing.oib,
          vatId: null,
          address: client.billing.address,
          guestNameOnInvoice: false,
        },
    note: client.note,
  }
}

function partnerRecord(partner: PlannedPartner): PlannedPartner {
  return {
    rowId: partner.rowId,
    name: partner.name,
    phone: partner.phone,
    email: partner.email,
    note: partner.note,
  }
}

function locationRecord(location: PlannedLocation): PlannedLocation {
  return {
    name: location.name,
    kind: location.kind,
    address: location.address,
    priceZone: location.priceZone,
  }
}

function blankPart2(): Part2 {
  return {
    target: null,
    map: [],
    hostContacts: [],
    businessPartnerContacts: [],
    reviewLists: [],
    exportBytes: null,
    locationPlan: { airportIata: null, locations: [] },
    clientPartnerPlan: emptyClientPartnerPlan(),
  }
}

function singleSegment(name: string): string | null {
  if (name.length === 0 || name.length > 180)
    return null
  if (name === '.' || name === '..')
    return null
  if (name.includes('/') || name.includes('\\') || name.includes('\0'))
    return null
  return name
}

function safeRelative(relative: string): boolean {
  if (relative.length === 0 || relative.startsWith('/') || relative.includes('\\') || relative.includes('\0'))
    return false
  return relative.split('/').every(part => part.length > 0 && part !== '.' && part !== '..')
}

async function listFiles(root: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>()
  if (!existsSync(root))
    return files
  await walk(root, root, files)
  return files
}

async function walk(root: string, directory: string, files: Map<string, Buffer>): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) {
      await walk(root, full, files)
      continue
    }
    if (!entry.isFile())
      continue
    files.set(relative(root, full).split(sep).join('/'), await readFile(full))
  }
}

async function writeTree(root: string, files: Map<string, Buffer>): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  await chmod(root, 0o700)
  for (const [relative, bytes] of files) {
    if (!safeRelative(relative))
      throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
    const target = join(root, ...relative.split('/'))
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    await chmod(dirname(target), 0o700)
    await writeFile(target, bytes, { mode: 0o600 })
    await chmod(target, 0o600)
  }
}

function bundleOf(files: Map<string, Buffer>): Buffer {
  const parts: Buffer[] = [BUNDLE_MAGIC]
  for (const name of [...files.keys()].sort()) {
    const bytes = files.get(name)
    if (bytes === undefined)
      continue
    if (!safeRelative(name))
      throw new LegacyImportArchiveError(archiveMessages.couldNotClose)
    const nameBytes = Buffer.from(name, 'utf8')
    const header = Buffer.alloc(8)
    header.writeUInt32BE(nameBytes.length, 0)
    header.writeUInt32BE(bytes.length, 4)
    parts.push(header, nameBytes, bytes)
  }
  return Buffer.concat(parts)
}

function filesFromBundle(bundle: Buffer): Map<string, Buffer> {
  if (bundle.length < BUNDLE_MAGIC.length || !bundle.subarray(0, BUNDLE_MAGIC.length).equals(BUNDLE_MAGIC))
    throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
  const files = new Map<string, Buffer>()
  let offset = BUNDLE_MAGIC.length
  while (offset < bundle.length) {
    if (offset + 8 > bundle.length)
      throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
    const nameLength = bundle.readUInt32BE(offset)
    const dataLength = bundle.readUInt32BE(offset + 4)
    offset += 8
    if (nameLength > 1024 || dataLength > MAX_FILE_BYTES || offset + nameLength + dataLength > bundle.length)
      throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
    const name = bundle.subarray(offset, offset + nameLength).toString('utf8')
    offset += nameLength
    const data = Buffer.from(bundle.subarray(offset, offset + dataLength))
    offset += dataLength
    if (!safeRelative(name))
      throw new LegacyImportArchiveError(archiveMessages.couldNotRead)
    files.set(name, data)
  }
  return files
}

function sameFiles(left: Map<string, Buffer>, right: Map<string, Buffer>): boolean {
  if (left.size !== right.size)
    return false
  for (const [name, bytes] of left) {
    const other = right.get(name)
    if (other === undefined || other.length !== bytes.length || !other.equals(bytes))
      return false
  }
  return true
}

/**
 * Decrypt with the passphrase. False means the passphrase was rejected or
 * the ciphertext could not be read. GnuPG missing is thrown, because that
 * is not a wrong passphrase.
 */
type DecryptResult = 'ok' | 'rejected' | 'unreadable'

async function decryptTo(
  archivePath: string,
  output: string,
  passphrase: string,
  gnupgHome: string,
): Promise<DecryptResult> {
  try {
    await runGpg(gnupgHome, passphrase, [
      '--decrypt',
      '--output',
      output,
      archivePath,
    ])
    return 'ok'
  }
  catch (error) {
    if (error instanceof LegacyImportArchiveError && error.message === archiveMessages.gnupgRequired)
      throw error
    if (error instanceof GpgExit && error.badPassphrase)
      return 'rejected'
    return 'unreadable'
  }
}

function runGpg(gnupgHome: string, passphrase: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('gpg', [
      '--batch',
      '--yes',
      '--no-tty',
      '--pinentry-mode',
      'loopback',
      '--no-symkey-cache',
      '--homedir',
      gnupgHome,
      '--status-fd',
      '1',
      '--passphrase-fd',
      '3',
      ...args,
    ], {
      stdio: ['ignore', 'pipe', 'ignore', 'pipe'],
    })
    const status: Buffer[] = []
    child.stdout?.on('data', (chunk: Buffer) => {
      status.push(chunk)
    })
    const passphrasePipe = child.stdio[3]
    if (!isWritable(passphrasePipe)) {
      child.kill()
      reject(new LegacyImportArchiveError(archiveMessages.gnupgRequired))
      return
    }
    passphrasePipe.write(`${passphrase}\n`)
    passphrasePipe.end()
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT')
        reject(new LegacyImportArchiveError(archiveMessages.gnupgRequired))
      else
        reject(new GpgExit(false))
    })
    child.on('close', (code) => {
      if (code === 0)
        resolve()
      else
        reject(new GpgExit(Buffer.concat(status).includes('BAD_PASSPHRASE')))
    })
  })
}

const OPEN_READY_FILE = 'ready'

function openIsReady(): boolean {
  return existsSync(join(legacyImportWorkDirectory(), OPEN_READY_FILE))
}

async function markOpenReady(): Promise<void> {
  const target = join(legacyImportWorkDirectory(), OPEN_READY_FILE)
  await writeFile(target, 'ready\n', { mode: 0o600 })
  await chmod(target, 0o600)
}

/** GnuPG's own status line. It is not shown to the operator. */
class GpgExit extends Error {
  constructor(readonly badPassphrase: boolean) {
    super('gpg')
    this.name = 'GpgExit'
  }
}

function isWritable(stream: unknown): stream is Writable {
  return stream !== null && stream !== undefined && typeof stream === 'object' && 'write' in stream && 'end' in stream
}
