import { defineEventHandler, getRouterParam, readBody, toWebRequest } from 'h3'
import { changeMemberRole } from '../../../modules/tenancy'
import { releaseDepartingDriver } from '../../../modules/transfers'
import { memberHttpError, parseMemberUserId } from '../http'

/**
 * PATCH /api/members/:userId/role
 * Change a member's role. Admin-only. Body: { role: 'admin' | 'dispatcher' | 'driver' }
 * A change away from driver releases that Driver's future Rides in an app
 * transaction first (ADR-0068). The auth transaction is unchanged and runs
 * after that commit. `released` is how many Rides moved, including zero.
 */
export default defineEventHandler(async (event) => {
  const userId = parseMemberUserId(getRouterParam(event, 'userId'))

  try {
    const headers = toWebRequest(event).headers
    const body = await readBody(event)
    const released = await releaseDepartingDriver(headers, userId, body, 'role_change')
    await changeMemberRole(headers, userId, body)
    return { changed: true, released }
  }
  catch (error) {
    memberHttpError(error)
  }
})
