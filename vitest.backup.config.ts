import { defineConfig } from 'vitest/config'

// Disposable Postgres 18, and the legacy-import archive tests (GnuPG).
// The fast job has no Docker. Later import tickets add files, not configuration.
//
// Every archive file uses scripts/legacy-import/.work and deletes it when
// the file ends. Files in parallel make one see a leftover directory, then
// delete the GnuPG home while gpg-agent still holds the worker's pipe, so
// vitest never exits. One work directory means one file at a time.
export default defineConfig({
  test: {
    include: ['scripts/backup-restore.test.mjs', 'scripts/legacy-import/**/*.archive.test.ts'],
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
})
