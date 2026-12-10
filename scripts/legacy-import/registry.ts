import type { LegacyImportModeName } from './args'
import type { LegacyImportMode } from './mode'
import { runAdd } from './modes/add'
import { runCheck } from './modes/check'
import { runClose } from './modes/close'
import { runImport } from './modes/import-mode'
import { runInvent } from './modes/invent'
import { runList } from './modes/list'

/**
 * Each mode is registered once, as the function its own module exports.
 * A later ticket edits that module, not this table.
 */
export const legacyImportModes: { readonly [Mode in LegacyImportModeName]: LegacyImportMode } = {
  list: runList,
  check: runCheck,
  import: runImport,
  invent: runInvent,
  add: runAdd,
  close: runClose,
}
