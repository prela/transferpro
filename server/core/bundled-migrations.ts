import journal from '../../db/migrations/meta/_journal.json' with { type: 'json' }

/**
 * How many migrations this build ships. Nitro inlines the JSON import, so
 * the runtime image does not need `db/` on disk. Readiness compares this
 * count with the rows the database has applied.
 */
export const bundledMigrationCount = journal.entries.length
