import type { LegacyExportResult } from './export-model'
import type { RecordType, ReportLine } from './report'

/**
 * The four ports a mode runs through (ADR-0066). Tests use the in-memory
 * fakes. The transport and the terminal have real adapters. The operator
 * command opens the archive as the staging store for list, check, and
 * import, and reads the export from that archive. Nothing here opens a
 * connection or reads an env file.
 */

export interface TransportRequest {
  readonly method: 'GET' | 'POST' | 'PUT'
  readonly path: string
  readonly body?: unknown
  /**
   * The expected-Tenant claim. Present on every write. A read omits it.
   */
  readonly expectedTenantId?: string
  /**
   * Set on the run's own requests. An interrupt aborts the one in flight
   * so the following sign-out is not stuck behind it. Sign-out omits it.
   */
  readonly signal?: AbortSignal
}

export interface TransportResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: unknown
}

/** One request at a time. The real adapter keeps the session cookie in memory. */
export interface Transport {
  send: (request: TransportRequest) => Promise<TransportResponse>
}

/** The spec's three sheets. Headers here are not the export's real headers. */
export const exportSheetNames = ['bookings', 'business-partners', 'bookers'] as const

export type ExportSheetName = (typeof exportSheetNames)[number]

export interface ExportSheet {
  readonly name: ExportSheetName
  readonly headers: readonly string[]
  readonly rows: readonly Readonly<Record<string, string>>[]
}

export type ExportSheets = readonly [ExportSheet, ExportSheet, ExportSheet]

/**
 * Yields the typed rows of the three sheets. A shape fault is a stop.
 * List mode is the first caller. The file adapters stay behind this port.
 */
export interface ExportSource {
  read: () => Promise<LegacyExportResult>
}

/**
 * A Location the rules would create. Kind is never `airport`.
 * `priceZone` is the export's raw zone, kept for part 1. It is not part
 * of the name or the address.
 */
export interface PlannedLocation {
  readonly name: string
  readonly kind: 'hotel' | 'address'
  readonly address: string | null
  readonly priceZone: string
}

/** The resolved set, plus the IATA code the airport spellings were set aside for. */
export interface LocationPlan {
  readonly airportIata: string | null
  readonly locations: readonly PlannedLocation[]
}

export function emptyLocationPlan(): LocationPlan {
  return { airportIata: null, locations: [] }
}

/**
 * Billing the list mode would write for a Client of kind agency or hotel.
 * The country is HR, the VAT id is empty, and the guest-name flag is off.
 * There is no contact person: the sheet names none (ADR-0066).
 */
export interface PlannedClientBilling {
  readonly legalName: string
  readonly country: 'HR'
  readonly oib: string
  readonly vatId: null
  readonly address: string
  readonly guestNameOnInvoice: false
}

/** A Client the business-partner rules would create. `rowId` is the review-list sequence. */
export interface PlannedClient {
  readonly rowId: number
  readonly name: string
  readonly kind: 'agency' | 'hotel' | 'individual'
  readonly billing: PlannedClientBilling | null
  readonly note: string | null
}

/** A Partner the same row would create. Phone and email stay in part 2, off the review list. */
export interface PlannedPartner {
  readonly rowId: number
  readonly name: string
  readonly phone: string | null
  readonly email: string | null
  readonly note: string | null
}

/** The resolved Clients and Partners. Empty until list mode has a set with no stop. */
export interface ClientPartnerPlan {
  readonly clients: readonly PlannedClient[]
  readonly partners: readonly PlannedPartner[]
}

export function emptyClientPartnerPlan(): ClientPartnerPlan {
  return { clients: [], partners: [] }
}

/**
 * Part 1. No personal data and no source key. The raw price zone is the
 * export's zone label, which the price-list grill still has to decide.
 */
export interface ProvenanceRecord {
  readonly transferproId: string
  readonly record: RecordType
  readonly priceZone: string
  readonly importedOn: string
}

/** The Tenant and the server a staging set was written for. */
export interface StagingTarget {
  readonly tenantId: string
  readonly server: string
}

/**
 * A source key is personal data (an OIB, or a name and an address).
 * It stays in part 2. A report line never carries it.
 */
export interface SourceMapping {
  readonly record: RecordType
  readonly transferproId: string
  readonly sourceKey: string
}

/** Host contact kept outside the database until a later module. */
export interface HostContact {
  readonly locationId: string
  readonly person: string
  readonly role: string
  readonly link: string
}

/**
 * Phone, emails, and payment term of a business-partner sheet row,
 * imported or not. A business partner of the export is not a Partner:
 * the row may become a Client, a Partner, or neither (ADR-0066).
 */
export interface BusinessPartnerContact {
  readonly sourceKey: string
  readonly phone: string
  readonly billingEmail: string
  readonly operationalEmail: string
  readonly paymentTerm: string
}

export interface ReviewListFile {
  readonly name: string
  readonly bytes: Uint8Array
}

/** Part 2. One encrypted copy on disk. The fake holds it in memory. */
export interface Part2 {
  readonly target: StagingTarget | null
  readonly map: readonly SourceMapping[]
  readonly hostContacts: readonly HostContact[]
  readonly businessPartnerContacts: readonly BusinessPartnerContact[]
  readonly reviewLists: readonly ReviewListFile[]
  readonly exportBytes: Uint8Array | null
  /** Filled by list mode. Empty until that mode has a set with no stop. */
  readonly locationPlan: LocationPlan
  /** Filled by list mode from the business-partner rules. Empty until that set has no stop. */
  readonly clientPartnerPlan: ClientPartnerPlan
}

export interface StagingStore {
  readPart1: () => Promise<readonly ProvenanceRecord[]>
  writePart1: (records: readonly ProvenanceRecord[]) => Promise<void>
  readPart2: () => Promise<Part2>
  writePart2: (part2: Part2) => Promise<void>
}

/**
 * Prompts and the report. The password and the passphrase exist only as
 * the return value of a prompt. They are never written to the report.
 */
export interface Terminal {
  promptEmail: () => Promise<string>
  promptPassword: () => Promise<string>
  promptPassphrase: () => Promise<string>
  /** Add asks a second time when it is creating an archive. */
  promptPassphraseAgain: () => Promise<string>
  confirm: (input: { readonly tenantName: string, readonly role: string }) => Promise<boolean>
  /**
   * Screen and the file in the operator's record directory. The directory
   * is omitted when the command did not name one. The lines never carry
   * free text.
   */
  printReport: (report: { readonly lines: readonly ReportLine[], readonly recordDirectory: string | undefined }) => void
}

export interface LegacyImportPorts {
  readonly transport: Transport
  readonly exportSource: ExportSource
  readonly staging: StagingStore
  readonly terminal: Terminal
}
