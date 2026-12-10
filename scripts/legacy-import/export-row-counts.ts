import type { ReportLine } from './report'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { legacySheetNames } from './export-shape'
import { exportShapeStop } from './report'

/**
 * The staging set's row-count file. Invent mode and the runbook read
 * this same name. The numbers are the data rows of each sheet. They are
 * not a constant in the repo: a run reads whatever file is in the
 * staging set, so the real export's size never has to be committed.
 */
export const EXPORT_ROW_COUNTS_FILE = 'export-row-counts.json'

const rowCountsSchema = z.strictObject({
  'Klijenti': z.number().int().nonnegative(),
  'Rezervacije 2026': z.number().int().nonnegative(),
  'Poslovni partneri': z.number().int().nonnegative(),
})

export type ExportRowCounts = z.infer<typeof rowCountsSchema>

export type ExportRowCountsResult
  = | { readonly ok: true, readonly counts: ExportRowCounts }
    | { readonly ok: false, readonly lines: readonly ReportLine[] }

/**
 * Read the counts from a staging directory. A missing file, a value, or
 * an unexpected key is a stop. The message and the lines never repeat
 * the file's text.
 */
export function readExportRowCounts(directory: string): ExportRowCountsResult {
  let text: string
  try {
    text = readFileSync(join(directory, EXPORT_ROW_COUNTS_FILE), 'utf8')
  }
  catch {
    return { ok: false, lines: [exportShapeStop({ fault: 'missing' })] }
  }
  return parseExportRowCounts(text)
}

export function parseExportRowCounts(text: string): ExportRowCountsResult {
  let value: unknown
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ''))
  }
  catch {
    return { ok: false, lines: [exportShapeStop({ fault: 'invalid' })] }
  }
  const parsed = rowCountsSchema.safeParse(value)
  if (parsed.success)
    return { ok: true, counts: parsed.data }
  return { ok: false, lines: countFaults(value) }
}

function countFaults(value: unknown): ReportLine[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return [exportShapeStop({ fault: 'invalid' })]
  const record = value as Record<string, unknown>
  const lines: ReportLine[] = []
  for (const sheet of legacySheetNames) {
    if (!Object.hasOwn(record, sheet))
      lines.push(exportShapeStop({ sheet, fault: 'missing' }))
    else if (!acceptedCount(record[sheet]))
      lines.push(exportShapeStop({ sheet, fault: 'invalid' }))
  }
  const known = new Set<string>(legacySheetNames)
  if (Object.keys(record).some(key => !known.has(key)))
    lines.push(exportShapeStop({ fault: 'invalid' }))
  if (lines.length === 0)
    lines.push(exportShapeStop({ fault: 'invalid' }))
  return lines
}

function acceptedCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}
