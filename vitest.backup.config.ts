import { defineConfig } from 'vitest/config'

// Disposable Postgres 18, and the legacy-import archive tests (GnuPG).
// The fast job has no Docker. Later import tickets add files, not configuration.
export default defineConfig({
  test: {
    include: ['scripts/backup-restore.test.mjs', 'scripts/legacy-import/**/*.archive.test.ts'],
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
})
