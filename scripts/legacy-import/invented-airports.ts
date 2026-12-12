import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Invented airport labels for tests. A mode does not import this module.
 * The pilot's spellings stay in the operator's airports file.
 */
export interface InventedAirportFile {
  readonly iata: string
  readonly spellings: readonly string[]
}

export const inventedAirport: InventedAirportFile = {
  iata: 'NTH',
  spellings: ['North Field'],
}

const sharedDirectory = mkdtempSync(join(tmpdir(), 'legacy-import-642-'))

export const inventedAirportsFile = writeAirportsFile(inventedAirport, sharedDirectory)

export function writeAirportsFile(
  airports: InventedAirportFile,
  directory = mkdtempSync(join(tmpdir(), 'legacy-import-642-')),
): string {
  const file = join(directory, 'airports.json')
  writeFileSync(file, `${JSON.stringify({ iata: airports.iata, spellings: [...airports.spellings] })}\n`)
  return file
}
