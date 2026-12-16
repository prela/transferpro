import { expect, it, vi } from 'vitest'

vi.mock('../../tenancy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../tenancy')>()
  return {
    ...actual,
    withTenantFromSession: async (
      _headers: Headers,
      run: (scope: { actor: { role: string, userId: string }, transaction: object }) => Promise<unknown>,
    ) => run({
      actor: { role: 'billing', userId: 'user-1' },
      transaction: {},
    }),
  }
})

const { listDrivers } = await import('./driver-access')
const { TenantAccessError } = await import('../../tenancy')

it('refuses an unknown role before it lists drivers', async () => {
  const error = await listDrivers(new Headers(), false).then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
})
