import type { ModeResult } from '../mode'

/**
 * Shared answer until a mode's own ticket replaces that module.
 * Each mode still exports its own function, so the registry can point
 * at one module and a later ticket edits only that file.
 */
export function notBuiltResult(): ModeResult {
  return { built: false, report: [] }
}
