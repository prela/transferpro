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

const { listRosterDay } = await import('./roster-access')
const { TenantAccessError } = await import('../../tenancy')

it('refuses an unknown role before it lists a roster day', async () => {
  const error = await listRosterDay(new Headers(), '2026-10-05').then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
})
