import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { locationIataSchema } from '../../shared/index'
import { isInsideCheckout, LegacyImportArgsError } from './args'
import { normaliseLegacyText } from './normalise'

/**
 * The airport the office entered, and the spellings the export uses for it.
 * The file is the operator's, outside the checkout, so a real spelling is
 * never a line of this repo (ADR-0067). List and invent read it. Check and
 * import use the IATA code list stored on the Location plan.
 */
export interface AirportConfig {
  /** Three letters, upper case, the same check as a Location's IATA code. */
  readonly iata: string
  /** The labels as written. Matching uses {@link normaliseLegacyText}. */
  readonly spellings: readonly string[]
}

const spellingSchema = z.string().transform(value => value.trim()).pipe(z.string().min(1))

/**
 * Unknown keys are refused. A typo must not drop a spelling, and a spare
 * field must not become a place to keep a name.
 */
const fileSchema = z.strictObject({
  iata: z.string(),
  spellings: z.array(spellingSchema).min(1),
})

/**
 * Read the airports file. Every failure is a fixed sentence: the path and
 * the file's text stay out of it, because both can carry a spelling.
 */
export function readAirportConfig(path: string | undefined): AirportConfig {
  if (path === undefined || path.trim() === '')
    throw new LegacyImportArgsError('List and invent need an airports file.')
  if (isInsideCheckout(path))
    throw new LegacyImportArgsError('The airports file must be outside the checkout.')

  let text: string
  try {
    text = readFileSync(path, 'utf8')
  }
  catch {
    throw new LegacyImportArgsError('The airports file cannot be read.')
  }

  // A spreadsheet may save a BOM. It is not part of the JSON.
  const body = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text
  let json: unknown
  try {
    json = JSON.parse(body)
  }
  catch {
    throw new LegacyImportArgsError('The airports file is not valid.')
  }

  const parsed = fileSchema.safeParse(json)
  if (!parsed.success)
    throw new LegacyImportArgsError('The airports file is not valid.')
  const iata = locationIataSchema.safeParse(parsed.data.iata)
  if (!iata.success || iata.data === null)
    throw new LegacyImportArgsError('The airports file is not valid.')
  // Punctuation alone normalises to nothing, so it would match no cell.
  if (parsed.data.spellings.some(spelling => normaliseLegacyText(spelling) === ''))
    throw new LegacyImportArgsError('The airports file is not valid.')

  return { iata: iata.data, spellings: parsed.data.spellings }
}
