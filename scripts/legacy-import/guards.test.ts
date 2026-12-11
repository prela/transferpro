import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ESLint } from 'eslint'
import { beforeAll, expect, it } from 'vitest'
import { LEGACY_IMPORT_WORK_DIRECTORY } from './work-directory'

/**
 * Static checks from the spec. The forbidden import is linted in memory,
 * the same way the driver gate is, because a file on disk would fail
 * `pnpm lint` before this test could show the message.
 */
const eslint = new ESLint({ cwd: process.cwd() })

beforeAll(async () => {
  await eslint.lintText('export {}\n', { filePath: 'server/core/index.ts' })
}, 30_000)

it('the package.json entry loads no env file', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
  const entry = pkg.scripts['legacy:import']
  expect(entry).toBe('node --import ./scripts/register-ts.mjs ./scripts/legacy-import/main.ts')
  expect(entry).not.toContain('--env-file')
  expect(entry).not.toContain('dotenv')
  expect(pkg.scripts.typecheck).toContain('tsc -p scripts/legacy-import/tsconfig.json --noEmit')
  const reader = (pkg as { devDependencies?: Record<string, string> }).devDependencies?.['read-excel-file']
  expect(reader).toMatch(/^\d+\.\d+\.\d+$/)
})

it('no file in the folder loads an env file or reads process.env', () => {
  const root = 'scripts/legacy-import'
  const files = readdirSync(root, { recursive: true })
    .map(name => join(root, String(name)))
    .filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  expect(files.length).toBeGreaterThan(0)
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    expect(source, file).not.toContain('--env-file')
    expect(source, file).not.toContain('dotenv')
    expect(source, file).not.toContain('loadEnvFile')
    expect(source, file).not.toContain('process.env')
  }
})

it('the archive asks GnuPG through the passphrase file descriptor', () => {
  const source = readFileSync('scripts/legacy-import/archive.ts', 'utf8')
  expect(source).toContain('--passphrase-fd')
  expect(source).toContain('--no-symkey-cache')
  expect(source).not.toMatch(/--passphrase(?!-fd)/)
  expect(source).not.toContain('BACKUP_GPG_PASSPHRASE')
})

it('git ignores the work directory and not the command', () => {
  const ignored = spawnSync('git', ['check-ignore', '-q', `${LEGACY_IMPORT_WORK_DIRECTORY}/plain.csv`])
  expect(ignored.status).toBe(0)
  const kept = spawnSync('git', ['check-ignore', '-q', 'scripts/legacy-import/main.ts'])
  expect(kept.status).toBe(1)
})

it('the fast, RLS, and archive suites already name this folder', () => {
  const fast = readFileSync('vitest.config.ts', 'utf8')
  const rls = readFileSync('vitest.rls.config.ts', 'utf8')
  const archive = readFileSync('vitest.backup.config.ts', 'utf8')
  expect(fast).toContain('\'scripts/legacy-import/**/*.test.ts\'')
  expect(fast).toContain('\'scripts/legacy-import/**/*.rls.test.ts\'')
  expect(fast).toContain('\'scripts/legacy-import/**/*.archive.test.ts\'')
  expect(rls).toContain('\'scripts/legacy-import/**/*.rls.test.ts\'')
  expect(archive).toContain('\'scripts/legacy-import/**/*.archive.test.ts\'')
  expect(readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('vitest.backup.config.ts')
})

// The archive files share scripts/legacy-import/.work and delete it when
// the file ends. Two files at once make one see a leftover directory and
// fail in a few milliseconds. Its cleanup then removes the GnuPG home
// while gpg-agent still holds the worker's pipe, so vitest never exits.
it('the archive suite runs one file at a time', () => {
  const archive = readFileSync('vitest.backup.config.ts', 'utf8')
  expect(archive).toContain('fileParallelism: false')
})

async function legacyImportBan(filePath: string, source: string) {
  const [result] = await eslint.lintText(source, { filePath })
  return (result?.messages ?? []).filter(message => message.ruleId === 'transferpro/no-legacy-import-import')
}

it('stops the server and the app from importing the legacy import', async () => {
  const forbidden: Array<[string, string]> = [
    ['server/api/leak.ts', `import { runLegacyImport } from '../../scripts/legacy-import/run'\n`],
    ['server/core/infrastructure.ts', `await import('../../scripts/legacy-import/run')\n`],
    ['app/leak.ts', `export { runLegacyImport } from '../scripts/legacy-import/run'\n`],
    ['app/components/leak.ts', `export * from '../../scripts/legacy-import/run'\n`],
    ['server/api/sheet.ts', `import readXlsxFile from 'read-excel-file/node'\n`],
    ['app/sheet.ts', `import readXlsxFile from 'read-excel-file'\n`],
  ]
  for (const [filePath, source] of forbidden) {
    const messages = await legacyImportBan(filePath, source)
    expect(messages, filePath).not.toEqual([])
  }

  const allowed: Array<[string, string]> = [
    ['scripts/legacy-import/run.ts', `import { parseLegacyImportArgs } from './args'\n`],
    ['scripts/legacy-import/spreadsheet-export.ts', `import readXlsxFile from 'read-excel-file/node'\n`],
    ['server/api/ok.ts', `import { z } from 'zod'\n`],
    ['shared/location.ts', `import { z } from 'zod'\n`],
  ]
  for (const [filePath, source] of allowed) {
    const messages = await legacyImportBan(filePath, source)
    expect(messages, filePath).toEqual([])
  }
})
