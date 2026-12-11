import type { LegacyExportResult } from './export-model'
import type { LegacyImportPorts, Part2, ProvenanceRecord, StagingStore, Terminal, Transport, TransportRequest, TransportResponse } from './ports'
import type { ReportLine } from './report'
import { emptyClientPartnerPlan, emptyLocationPlan } from './ports'

/**
 * In-memory ports for a mode test. Nothing is written to disk, and nothing
 * here is a row of the real export.
 */

export function emptyPart2(): Part2 {
  return {
    target: null,
    map: [],
    hostContacts: [],
    businessPartnerContacts: [],
    reviewLists: [],
    exportBytes: null,
    locationPlan: emptyLocationPlan(),
    clientPartnerPlan: emptyClientPartnerPlan(),
  }
}

export function fakeTransport(
  respond: (request: TransportRequest) => TransportResponse | Promise<TransportResponse>,
): { readonly transport: Transport, readonly requests: TransportRequest[] } {
  const requests: TransportRequest[] = []
  return {
    requests,
    transport: {
      async send(request) {
        requests.push(request)
        return respond(request)
      },
    },
  }
}

export function fakeExportSource(result: LegacyExportResult) {
  const parsed = result.ok
    ? { ok: true as const, export: result.export }
    : { ok: false as const, lines: [...result.lines] }
  return {
    async read() {
      return parsed
    },
  }
}

function emptyLegacyExport(): LegacyExportResult {
  return { ok: true, export: { bookers: [], bookings: [], businessPartners: [] } }
}

export function fakeStagingStore(initial?: {
  readonly part1?: readonly ProvenanceRecord[]
  readonly part2?: Part2
}): { readonly store: StagingStore, readonly snapshot: () => { readonly part1: readonly ProvenanceRecord[], readonly part2: Part2 } } {
  let part1: readonly ProvenanceRecord[] = [...(initial?.part1 ?? [])]
  let part2: Part2 = initial?.part2 ?? emptyPart2()
  return {
    store: {
      async readPart1() {
        return part1
      },
      async writePart1(records) {
        part1 = [...records]
      },
      async readPart2() {
        return part2
      },
      async writePart2(next) {
        part2 = next
      },
    },
    snapshot: () => ({ part1, part2 }),
  }
}

export function fakeTerminal(answers: {
  readonly email?: string
  readonly password?: string
  readonly passphrase?: string
  readonly passphraseAgain?: string
  readonly confirm?: boolean
}): {
  readonly terminal: Terminal
  readonly prompts: readonly string[]
  readonly reports: Array<{ readonly lines: readonly ReportLine[], readonly recordDirectory: string | undefined }>
} {
  const prompts: string[] = []
  const reports: Array<{ readonly lines: readonly ReportLine[], readonly recordDirectory: string | undefined }> = []
  return {
    prompts,
    reports,
    terminal: {
      async promptEmail() {
        prompts.push('email')
        return answers.email ?? ''
      },
      async promptPassword() {
        prompts.push('password')
        return answers.password ?? ''
      },
      async promptPassphrase() {
        prompts.push('passphrase')
        return answers.passphrase ?? ''
      },
      async promptPassphraseAgain() {
        prompts.push('passphrase-again')
        return answers.passphraseAgain ?? ''
      },
      async confirm(input) {
        prompts.push(`confirm:${input.role}`)
        return answers.confirm ?? false
      },
      printReport(report) {
        reports.push({ lines: [...report.lines], recordDirectory: report.recordDirectory })
      },
    },
  }
}

export function fakePorts(parts: {
  readonly transport?: Transport
  readonly exportSource?: LegacyImportPorts['exportSource']
  readonly staging?: StagingStore
  readonly terminal?: Terminal
} = {}): LegacyImportPorts {
  const transport = parts.transport ?? fakeTransport(() => ({ status: 204, headers: {}, body: null })).transport
  const exportSource = parts.exportSource ?? fakeExportSource(emptyLegacyExport())
  const staging = parts.staging ?? fakeStagingStore().store
  const terminal = parts.terminal ?? fakeTerminal({}).terminal
  return { transport, exportSource, staging, terminal }
}
