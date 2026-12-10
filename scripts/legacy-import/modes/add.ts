import type { LegacyImportMode } from '../mode'
import { notBuiltResult } from './not-built'

/**
 * Encrypt a named file into the archive and verify it. The original stays.
 * The archive ticket replaces this module.
 */
export const runAdd: LegacyImportMode = async () => notBuiltResult()
