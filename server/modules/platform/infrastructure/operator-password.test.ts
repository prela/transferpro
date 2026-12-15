import { expect, it } from 'vitest'
import { createSuperadmin, PlatformOperatorError, setSuperadminPassword } from './operator'

/**
 * A common password is refused before any connection, with one sentence
 * that does not include it. A short password keeps the length sentence.
 */
const unreachableOwnerUrl = 'postgres://transferpro_owner:pw@127.0.0.1:1/transferpro'
const common = 'qwertyui'

it('refuses a common password when creating a platform owner', async () => {
  const error = await createSuperadmin({
    name: 'Owner',
    email: 'owner@example.test',
    password: common,
    migrateDatabaseUrl: unreachableOwnerUrl,
  }).then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(PlatformOperatorError)
  expect((error as Error).message).toBe('Password is too common.')
  expect((error as Error).message).not.toContain(common)
})

it('refuses a common password when setting a platform owner password', async () => {
  const error = await setSuperadminPassword({
    email: 'owner@example.test',
    password: common,
    migrateDatabaseUrl: unreachableOwnerUrl,
  }).then(() => null, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(PlatformOperatorError)
  expect((error as Error).message).toBe('Password is too common.')
  expect((error as Error).message).not.toContain(common)
})

it('keeps the length sentence for a short platform owner password', async () => {
  await expect(createSuperadmin({
    name: 'Owner',
    email: 'owner@example.test',
    password: 'short',
    migrateDatabaseUrl: unreachableOwnerUrl,
  })).rejects.toThrow('Password must be 8 to 128 characters.')
  await expect(setSuperadminPassword({
    email: 'owner@example.test',
    password: 'short',
    migrateDatabaseUrl: unreachableOwnerUrl,
  })).rejects.toThrow('Password must be 8 to 128 characters.')
})
