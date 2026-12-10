import type { LegacyImportMode } from '../mode'
import { notBuiltResult } from './not-built'

/**
 * Sign in, read, and build the plan. No write.
 * The check tickets replace this module.
 */
export const runCheck: LegacyImportMode = async () => notBuiltResult()
