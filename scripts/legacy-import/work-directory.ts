/**
 * Plain text of a legacy-import run (ADR-0067).
 * Git ignores this path. The archive adapter decrypts into it and removes it
 * on the way out. A leftover directory stops the next run.
 */
export const LEGACY_IMPORT_WORK_DIRECTORY = 'scripts/legacy-import/.work'
