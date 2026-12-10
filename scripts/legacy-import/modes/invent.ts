import type { LegacyImportMode } from '../mode'
import { notBuiltResult } from './not-built'

/**
 * The invented export, from the real archive's shape, into the rehearsal's
 * own set. No sign-in and no write to Transferpro.
 * The invent ticket replaces this module.
 */
export const runInvent: LegacyImportMode = async () => notBuiltResult()
