import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Plain text of a legacy-import run (ADR-0067).
 * Git ignores this path. The archive adapter decrypts into it and removes it
 * on the way out. A leftover directory stops the next run.
 */
export const LEGACY_IMPORT_WORK_DIRECTORY = 'scripts/legacy-import/.work'

/**
 * Absolute path of the work directory. The relative constant is what git
 * ignores. Resolving from this file keeps the directory inside the checkout
 * when the process was not started from the checkout root.
 */
export function legacyImportWorkDirectory(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '.work')
}

/**
 * The checkout that holds this script. Paths are judged against this
 * directory, not against the process's working directory, so a start
 * from another directory cannot place the archive inside the repo.
 */
export function legacyImportCheckoutRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..')
}
