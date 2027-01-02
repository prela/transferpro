import { expect, it, vi } from 'vitest'
import { configureLogger, getLogger } from './index'
import { assertMigrationCounts, guardReadiness, NotReadyError } from './readiness'

/**
 * Readiness seam: the probe is the database and the runtime-role check.
 * The HTTP route only reports what this function decides.
 */
it('stays ready when the probe accepts the connections', async () => {
  await expect(guardReadiness(async () => {})).resolves.toBeUndefined()
})

it('answers 503 without the probe error when the database is unusable', async () => {
  const error = await guardReadiness(async () => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:1 password=secret')
  }).catch(caught => caught)

  expect(error).toBeInstanceOf(NotReadyError)
  expect(error).toMatchObject({ statusCode: 503, message: 'Not ready' })
  expect(String(error)).not.toContain('secret')
  expect(String(error)).not.toContain('ECONNREFUSED')
})

/**
 * Migration-count seam: readiness compares applied rows with the journal
 * the build shipped. The HTTP body stays the same 503 as a dead database.
 */
it('answers 503 when the database has applied fewer migrations than the build', () => {
  configureLogger('debug')
  const warn = vi.spyOn(getLogger(), 'warn')

  let error: unknown
  try {
    assertMigrationCounts(75, 76)
  }
  catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(NotReadyError)
  expect(error).toMatchObject({ statusCode: 503, message: 'Not ready' })
  expect(String(error)).not.toContain('drizzle')
  expect(String(error)).not.toContain('__drizzle_migrations')
  expect(warn).toHaveBeenCalledWith(
    { applied: 75, bundled: 76 },
    'database is behind the bundled migrations',
  )
})

it('stays ready when applied migrations equal the bundled journal', () => {
  expect(() => assertMigrationCounts(76, 76)).not.toThrow()
})

it('stays ready when the database has applied more migrations than the build', () => {
  // A rollback to the previous image must still become ready.
  expect(() => assertMigrationCounts(77, 76)).not.toThrow()
})
