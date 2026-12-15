import { appendResponseHeader, defineEventHandler, readBody, toWebRequest } from 'h3'
import { acceptMemberInvitation, repairInvitationRequest } from '../../modules/tenancy'
import { invitationHttpError } from './http'

/**
 * Creates an account only for a valid invitation, or accepts one for a
 * session whose email matches. The limit matches email sign-in and keys
 * on the same resolved client address, not the socket. The clear drops a
 * session cookie scoped to this path. It does not touch the Path=/ session.
 */
export default defineEventHandler(async (event) => {
  const request = await repairInvitationRequest(toWebRequest(event).headers)
  appendResponseHeader(event, 'set-cookie', request.clearShadow)
  try {
    const result = await acceptMemberInvitation(
      await readBody(event),
      request.headers,
    )
    for (const cookie of result.cookies)
      appendResponseHeader(event, 'set-cookie', cookie)
    return { ok: true }
  }
  catch (error) {
    invitationHttpError(error)
  }
})
