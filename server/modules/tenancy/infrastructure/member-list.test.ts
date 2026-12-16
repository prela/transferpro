import type { TenantTransaction } from '../../../core/index'
import { expect, it } from 'vitest'
import { TenantAccessError } from './require-role'
import { readMemberList } from './session'

/**
 * The session gate drops a membership role it does not know before the
 * handler runs. This test passes that role in, so the refusal is the
 * member-list allow-list and the query does not run.
 */
it('refuses an unknown role before it lists members', async () => {
  const transaction: TenantTransaction = {
    execute() {
      throw new Error('the list was queried')
    },
  }
  const error = await readMemberList({ role: 'billing' }, transaction, async () => new Map())
    .then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
})
