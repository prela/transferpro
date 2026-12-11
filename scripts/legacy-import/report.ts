import type { ExportShapeField, LegacySheetName } from './export-shape'
import { z } from 'zod'
import { exportShapeFields, legacySheetNames } from './export-shape'

/**
 * A report line (ADR-0066). Every finding is a stop or a report line.
 * The reason codes are that record's closed set, plus the stops the spec
 * added and the owner accepted: a sheet that does not match, a refused
 * confirmation, a failed request, a Retry-After longer than 60 seconds,
 * the closing look, a rejected passphrase (ADR-0067), and an archived
 * airport. The office restores that card or enters the airport again.
 *
 * A line has no field that can carry free text. A name, an address, a
 * phone, an email, an OIB, or a note cannot be stored on it. `field` is a
 * route field name, or, for an export-shape stop, a header from the
 * closed list. `sheet` is one of the three sheet names, and only on an
 * export-shape stop. Neither is the cell's value. `transferproId` is a
 * uuid. `requestId` is the server's request id: letters, digits, `.`,
 * `_`, and `-` only, the
 * same bound as `acceptRequestId` in `server/core/logger.ts`, so a space
 * or an email cannot be stored on a line. `status` is an HTTP status.
 */

/** Stops. Nothing is written, or the run stops where it is. */
export const stopReasons = [
  'airport-not-found',
  'airport-archived',
  'verdict-invalid',
  'review-list-mismatch',
  'route-limit',
  'name-conflict',
  'mapped-record-missing',
  'staging-other-target',
  'demo-tenant',
  'no-active-tenant',
  'active-tenant-mismatch',
  'role-refused',
  'tenant-unconfirmed',
  'leftover-work-directory',
  'export-shape',
  'invented-value-matched',
  'confirmation-refused',
  'request-failed',
  'retry-after-too-long',
  'passphrase-rejected',
] as const

/** Report lines. The import may proceed. */
export const reportReasons = [
  'client-without-billing',
  'pair-kept-separate',
  'row-without-verdict',
  'record-adopted',
  'billing-already-present',
  'note-already-present',
  'same-name-after-import',
] as const

export const reasonCodes = [...stopReasons, ...reportReasons] as const

export type ReasonCode = (typeof reasonCodes)[number]

/**
 * What the line is about. A business-partner row that never becomes a
 * Client or a Partner is a review-list row: its id is a sequence number,
 * never a source key.
 */
export const recordTypes = [
  'location',
  'client',
  'partner',
  'tenant',
  'session',
  'review-list',
  'archive',
] as const

export type RecordType = (typeof recordTypes)[number]

/**
 * Route field names a schema fault may name. Values are not in this list.
 * Location, Client, billing details, Client note, and Partner.
 */
export const reportFields = [
  'name',
  'kind',
  'address',
  'iata',
  'place',
  'legalName',
  'country',
  'oib',
  'vatId',
  'guestNameOnInvoice',
  'phone',
  'email',
  'note',
  'version',
] as const

export type ReportField = (typeof reportFields)[number]

/** The kind of a schema fault. Never the rejected value. */
export const faultKinds = ['missing', 'too-long', 'invalid'] as const

export type FaultKind = (typeof faultKinds)[number]

/**
 * Same bound as `acceptRequestId`: letters, digits, `.`, `_`, `-`.
 * A space or an email is not a request id.
 */
const requestIdSchema = z.string().regex(/^\w[\w.-]{0,127}$/)

const stopReasonSet = new Set<string>(stopReasons)
const reportReasonSet = new Set<string>(reportReasons)

export const reportLineSchema = z.strictObject({
  class: z.enum(['stop', 'report']),
  reason: z.enum(reasonCodes),
  record: z.enum(recordTypes),
  /** Sequence number on a review list. Never a source key. */
  rowId: z.number().int().positive().optional(),
  transferproId: z.uuid().optional(),
  /** HTTP status of a failed request. */
  status: z.number().int().min(100).max(599).optional(),
  requestId: requestIdSchema.optional(),
  /**
   * A route field, or a header of the export when the reason is
   * `export-shape`. A string from the file that is not in either list
   * cannot be stored here.
   */
  field: z.union([z.enum(reportFields), z.enum(exportShapeFields)]).optional(),
  fault: z.enum(faultKinds).optional(),
  /** Which sheet failed. Only an export-shape stop may name one. */
  sheet: z.enum(legacySheetNames).optional(),
}).refine(line => line.class === 'stop'
  ? stopReasonSet.has(line.reason)
  : reportReasonSet.has(line.reason), { message: 'The reason does not belong to that class.' }).refine((line) => {
  if (line.sheet !== undefined && line.reason !== 'export-shape')
    return false
  if (line.field === undefined)
    return true
  const header = (exportShapeFields as readonly string[]).includes(line.field)
  return line.reason === 'export-shape' ? header : !header
}, { message: 'The field does not belong to that reason.' })

export type ReportLine = z.infer<typeof reportLineSchema>

export class ReportLineError extends Error {
  constructor() {
    super('The report line is not valid.')
    this.name = 'ReportLineError'
  }
}

/**
 * Accept a report line. The error is a fixed sentence, so a rejected
 * value is never repeated.
 */
export function parseReportLine(input: unknown): ReportLine {
  const parsed = reportLineSchema.safeParse(input)
  if (!parsed.success)
    throw new ReportLineError()
  return parsed.data
}

/**
 * A shape stop. The field is an expected header and the fault is the
 * kind of mismatch. The cell's value is not an argument, so it cannot
 * reach the line.
 */
export function exportShapeStop(input: {
  readonly sheet?: LegacySheetName
  readonly field?: ExportShapeField
  readonly fault: FaultKind
  readonly rowId?: number
}): ReportLine {
  return parseReportLine({
    class: 'stop',
    reason: 'export-shape',
    record: 'review-list',
    ...(input.sheet === undefined ? {} : { sheet: input.sheet }),
    ...(input.field === undefined ? {} : { field: input.field }),
    fault: input.fault,
    ...(input.rowId === undefined ? {} : { rowId: input.rowId }),
  })
}
