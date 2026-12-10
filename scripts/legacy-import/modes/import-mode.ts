import type { LegacyImportMode } from '../mode'
import { notBuiltResult } from './not-built'

/**
 * The whole check, then the writes, only when the check has no stop.
 * The import ticket replaces this module.
 */
export const runImport: LegacyImportMode = async () => notBuiltResult()
