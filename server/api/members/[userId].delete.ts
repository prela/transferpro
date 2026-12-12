import { defineEventHandler, getRouterParam, toWebRequest } from 'h3'
import { removeTenantMember } from '../../modules/tenancy'
import { releaseDepartingDriver } from '../../modules/transfers'
import { readOfficeBody } from '../tenant-changed'
import { memberHttpError, parseMemberUserId } from './http'

/**
 * DELETE /api/members/:userId
 * Remove a member from the Tenant. Admin-only. All sessions for that member
 * in this Tenant are revoked immediately.
 * A driver member's future Rides are released in an app transaction first
 * (ADR-0068). The auth transaction is unchanged and runs after that commit.
 * `released` is how many Rides moved, including zero.
 */
export default defineEventHandler(async (event) => {
  const userId = parseMemberUserId(getRouterParam(event, 'userId'))

  try {
    const headers = toWebRequest(event).headers
    const body = await readOfficeBody(event)
    const released = await releaseDepartingDriver(headers, userId, body, 'removal')
    await removeTenantMember(headers, userId, body)
    return { removed: true, released }
  }
  catch (error) {
    memberHttpError(error)
  }
})
