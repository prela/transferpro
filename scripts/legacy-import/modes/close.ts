import type { LegacyImportMode } from '../mode'
import { notBuiltResult } from './not-built'

/**
 * Finish a work directory left over from a broken run.
 * The archive ticket replaces this module.
 */
export const runClose: LegacyImportMode = async () => notBuiltResult()
