import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['server/**/*.test.ts', 'shared/**/*.test.ts', 'scripts/**/*.test.mjs', 'app/**/*.test.ts', 'scripts/legacy-import/**/*.test.ts'],
    // The cross-tenant proof needs Postgres. CI runs it; pre-commit does not.
    // The disposable restore and the legacy-import archive tests need Docker
    // or GnuPG and run in the slow CI job. Later import tickets add files,
    // not configuration.
    exclude: ['server/**/*.rls.test.ts', 'scripts/backup-restore.test.mjs', 'scripts/legacy-import/**/*.rls.test.ts', 'scripts/legacy-import/**/*.archive.test.ts', 'node_modules/**'],
    passWithNoTests: true,
  },
})
