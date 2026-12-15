import process from 'node:process'
import { beforeAll } from 'vitest'

/**
 * The suite loader and each file put the migrator URL on the process so
 * an owner connection can copy it into a local. App boot refuses that
 * name. This hook runs after that copy and before the file's own
 * beforeAll, which is when session code first reads the app env.
 * The file lives outside `server/` so the Nuxt build does not load it.
 * The e2e server removes the same name before the app starts. ADR-0043.
 */
beforeAll(() => {
  delete process.env.DATABASE_MIGRATE_URL
})
