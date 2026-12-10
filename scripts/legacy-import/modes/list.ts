import type { LegacyImportMode } from '../mode'
import { notBuiltResult } from './not-built'

/**
 * Review lists, with no sign-in and no write.
 * The list ticket replaces this module.
 */
export const runList: LegacyImportMode = async () => notBuiltResult()
