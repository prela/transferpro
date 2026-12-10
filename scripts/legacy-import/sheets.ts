import type { ExportSheets } from './ports'
import { z } from 'zod'

/**
 * Zod at the sheet boundary (AGENTS.md: imported bookings). The columns
 * are not known yet: the owner still has to review the export's shape,
 * and no real header is written here. This check is three named sheets
 * of string cells. The export-model ticket narrows the columns in its
 * own module. A rejected value is not repeated.
 */
function sheetSchema(name: 'bookings' | 'business-partners' | 'bookers') {
  return z.strictObject({
    name: z.literal(name),
    headers: z.array(z.string()),
    rows: z.array(z.record(z.string(), z.string())),
  })
}

const exportSheetsSchema = z.tuple([
  sheetSchema('bookings'),
  sheetSchema('business-partners'),
  sheetSchema('bookers'),
])

export class ExportSheetsError extends Error {
  constructor() {
    super('The export sheets are not valid.')
    this.name = 'ExportSheetsError'
  }
}

export function parseExportSheets(input: unknown): ExportSheets {
  const parsed = exportSheetsSchema.safeParse(input)
  if (!parsed.success)
    throw new ExportSheetsError()
  return parsed.data
}
