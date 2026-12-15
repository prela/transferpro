import type { account, invitation, member, organization, session, user, verification } from '../../../../db/auth-schema'
import type { AppEnv, Logger } from '../../../core/index'
import type { Mailer } from './mailer'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware, getIP, isAPIError } from 'better-auth/api'
import { hashPassword } from 'better-auth/crypto'
import { organization as organizationPlugin } from 'better-auth/plugins'
import { drizzle } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import { z } from 'zod'
import * as authSchema from '../../../../db/auth-schema'
import { commonPasswordCode, commonPasswordRefusal, commonPasswordRule, DRIVER_HELD_SESSION_MS, OFFICE_SESSION_MS, passwordLengthLimits, passwordLengthRule, SUPERADMIN_SESSION_SECONDS, tenantRoleSchema } from '../../../../shared'
import { getLogger, nodeEnv } from '../../../core/index'
import { noticePasswordChanged, passwordMailAccount, queuePasswordChangedMail } from './password-changed'
import { createResetMailLimiter, deleteRemainingResetTokens, hashResetPasswordIdentifier, queuePasswordReset, RESET_PASSWORD_IDENTIFIER_PREFIX, RESET_PASSWORD_TOKEN_SECONDS } from './password-reset'
import { invitationExpiresInSeconds, organizationRoles } from './tenant-roles'

/**
 * A Tenant is one Better Auth organization.
 * This pool is the auth role. The app role never receives these tables.
 */
const schema = {
  user: authSchema.user,
  session: authSchema.session,
  account: authSchema.account,
  verification: authSchema.verification,
  organization: authSchema.organization,
  member: authSchema.member,
  invitation: authSchema.invitation,
} satisfies {
  user: typeof user
  session: typeof session
  account: typeof account
  verification: typeof verification
  organization: typeof organization
  member: typeof member
  invitation: typeof invitation
}

const membershipRow = z.object({
  organization_id: z.string(),
  role: z.string(),
})

/**
 * Better Auth's own member routes, refused over HTTP (404). Role changes and
 * removals go through /api/members, which holds the Tenant lock, refuses
 * self and last-admin changes, and deletes sessions. update-member-role lets
 * the creator role (admin) past its permission check, and leave skips the
 * lock. The reads return every member's or invitee's email to any member,
 * a driver too; the app reads app.tenant_member and app.tenant_invitation.
 * Server-side `auth.api` calls are not affected.
 */
const disabledPaths = [
  '/organization/update-member-role',
  '/organization/remove-member',
  '/organization/leave',
  '/organization/list-members',
  '/organization/get-full-organization',
  '/organization/list-invitations',
  // The invite goes through /api/invitations, which writes the mail outbox
  // entry (ADR-0045). This route would create an invitation with no mail.
  '/organization/invite-member',
]

export interface Membership {
  readonly organizationId: string
  readonly role: string
}

/**
 * Better Auth enables its limiter in production and leaves it off in development.
 * The sign-in rule is written here so production cannot lose it in a later bump.
 * Three attempts per 10 seconds on `/sign-in/email`.
 */
const emailAttemptRule = {
  window: 10,
  max: 3,
} as const

export function signInRateLimit(nodeEnv: string | undefined) {
  return {
    enabled: nodeEnv === 'production',
    window: 60,
    max: 100,
    customRules: {
      '/sign-in/email': emailAttemptRule,
    },
  }
}

/**
 * The client address Better Auth would use for its own limits.
 * Trusted hops are stripped from the right of the forwarded header.
 * An unresolved request shares one bucket. The key matches the library's
 * unresolved key, so sign-in and invitation accept agree when the header
 * cannot be trusted. ADR-0072.
 */
export function acceptClientAddress(headers: Headers, trustedProxies: readonly string[]): string {
  const resolved = getIP(headers, {
    advanced: {
      ipAddress: {
        trustedProxies: [...trustedProxies],
      },
    },
  })
  return resolved ?? 'no-trusted-ip'
}

/** Same window and max as email sign-in. Disabled outside production, same as that rule. */
export function acceptAttemptLimit(nodeEnv: string | undefined) {
  const signIn = signInRateLimit(nodeEnv)
  const email = signIn.customRules['/sign-in/email']
  return {
    enabled: signIn.enabled,
    window: email.window,
    max: email.max,
  }
}

/**
 * Counts attempts inside one process. `window` is seconds, matching Better Auth.
 * A disabled rule allows every attempt and stores nothing.
 */
export function createAttemptLimiter(rule: { enabled: boolean, window: number, max: number }) {
  const hits = new Map<string, number[]>()
  return function allow(key: string, nowMs: number): boolean {
    if (!rule.enabled)
      return true
    const horizon = nowMs - rule.window * 1000
    const recent = (hits.get(key) ?? []).filter(at => at > horizon)
    if (recent.length >= rule.max) {
      hits.set(key, recent)
      return false
    }
    recent.push(nowMs)
    hits.set(key, recent)
    return true
  }
}

const invitationRow = z.object({
  id: z.string(),
  email: z.string(),
  role: z.string().nullable(),
  status: z.string(),
  expires_at: z.coerce.date(),
  organization_id: z.string(),
})

const invitationForMailRow = z.object({
  email: z.string().min(1),
  role: z.string().nullable(),
  status: z.string(),
  expires_at: z.coerce.date(),
  tenant_name: z.string().min(1),
})

/** What the outbox needs to compose an invitation and decide whether it is current. */
export interface InvitationForMailRecord {
  readonly email: string
  readonly role: string | null
  readonly status: string
  readonly expiresAt: Date
  readonly tenantName: string
}

export interface InvitationRecord {
  readonly id: string
  readonly email: string
  readonly role: string | null
  readonly status: string
  readonly expiresAt: Date
  readonly organizationId: string
}

/**
 * Eight hours after the session was created, and not a sliding window.
 * A Tenant member is capped from the same instant: sixteen hours on the
 * row, and the trigger lowers an office membership to twelve (ADR-0057).
 * The select lists user_id, created_at, and the active company only.
 */
const sessionStamp = z.object({
  user_id: z.string(),
  created_at: z.coerce.date(),
  active_organization_id: z.string().nullable().optional(),
})

interface SessionHookContext {
  getSignedCookie?: (name: string, secret: string) => Promise<string | false | null | undefined>
  context?: {
    secret?: string
    authCookies?: { sessionToken?: { name?: string } }
  }
}

/**
 * A refresh sends only the new expiresAt. The signed cookie is the token
 * of the row, so the cap can still be measured from created_at.
 * The database trigger is the backstop when this context is missing.
 */
async function sessionToken(context: unknown): Promise<string | undefined> {
  if (typeof context !== 'object' || context === null)
    return undefined
  const hook = context as SessionHookContext
  const name = hook.context?.authCookies?.sessionToken?.name
  const secret = hook.context?.secret
  if (!name || !secret || !hook.getSignedCookie)
    return undefined
  const token = await hook.getSignedCookie(name, secret)
  return typeof token === 'string' && token !== '' ? token : undefined
}

interface SessionStamp {
  readonly userId: string
  readonly createdAt: Date
  readonly activeOrganizationId: string | null
}

async function loadSessionStamp(
  pool: pg.Pool,
  session: { id?: string, userId?: string, createdAt?: Date, activeOrganizationId?: string | null },
  context?: unknown,
): Promise<SessionStamp | undefined> {
  let userId = session.userId
  let createdAt = session.createdAt
  let activeOrganizationId = session.activeOrganizationId ?? null
  if (!userId || !createdAt) {
    const token = await sessionToken(context)
    const existing = session.id
      ? await pool.query('select user_id, created_at, active_organization_id from auth.session where id = $1', [session.id])
      : token
        ? await pool.query('select user_id, created_at, active_organization_id from auth.session where token = $1', [token])
        : undefined
    const row = sessionStamp.safeParse(existing?.rows[0])
    if (row.success) {
      userId ??= row.data.user_id
      createdAt ??= row.data.created_at
      if (activeOrganizationId === null)
        activeOrganizationId = row.data.active_organization_id ?? null
    }
  }
  if (!userId || !createdAt)
    return undefined
  return { userId, createdAt, activeOrganizationId }
}

/**
 * The active membership decides twelve or sixteen hours. One membership
 * and no company yet uses that membership: a Driver's row has to survive
 * until the company is set, or the hold can never be seen. Two companies
 * and none active stay at twelve hours.
 */
async function memberExpiresAt(pool: pg.Pool, stamp: SessionStamp): Promise<Date> {
  const roles = stamp.activeOrganizationId
    ? await pool.query(
        'select role from auth.member where user_id = $1 and organization_id = $2',
        [stamp.userId, stamp.activeOrganizationId],
      )
    : await pool.query('select role from auth.member where user_id = $1', [stamp.userId])
  const only = !stamp.activeOrganizationId && roles.rows.length === 1 ? roles.rows[0] : undefined
  const role = stamp.activeOrganizationId ? roles.rows[0]?.role : only?.role
  const life = role === 'driver' ? DRIVER_HELD_SESSION_MS : OFFICE_SESSION_MS
  return new Date(stamp.createdAt.getTime() + life)
}

async function capSession(
  pool: pg.Pool,
  session: { id?: string, userId?: string, createdAt?: Date, activeOrganizationId?: string | null },
  context: unknown,
) {
  const stamp = await loadSessionStamp(pool, session, context)
  if (!stamp)
    return
  const grant = await pool.query(
    'select user_id from platform.superadmin where user_id = $1',
    [stamp.userId],
  )
  const expiresAt = (grant.rowCount ?? 0) > 0
    ? new Date(stamp.createdAt.getTime() + SUPERADMIN_SESSION_SECONDS * 1000)
    : await memberExpiresAt(pool, stamp)
  // Only the expiry. Spreading the session back overwrites the new token
  // after a password change, and the first cookie is then already dead.
  return { data: { expiresAt } }
}

export function createAuth(
  env: Pick<AppEnv, 'AUTH_DATABASE_URL' | 'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL'> & {
    /**
     * Optional so a test that builds the auth role directly can omit it.
     * Boot always passes the parsed list. Empty leaves the library on its
     * single-address header rule.
     */
    readonly TRUSTED_PROXIES?: readonly string[]
  },
  options?: {
    mailer?: Mailer
    rateLimit?: ReturnType<typeof signInRateLimit>
    /**
     * Invitation accept. Tests pass the production rule. The app uses
     * `NODE_ENV`, which leaves the limit off in test.
     */
    acceptLimit?: ReturnType<typeof acceptAttemptLimit>
    logger?: Logger
  },
) {
  const pool = new pg.Pool({ connectionString: env.AUTH_DATABASE_URL })
  const db = drizzle(pool, { schema })
  // Secure only in production, so a local http sign-in still sets a cookie.
  // The name prefix `__Secure-` is tied to that flag by Better Auth.
  const secureCookies = nodeEnv() === 'production'
  const allowResetMail = createResetMailLimiter()
  const trustedProxies = [...(env.TRUSTED_PROXIES ?? [])]
  // One counter per auth handle. Production has one handle for the process.
  // A test can pass the production rule without turning the limit on for
  // every other handle in the same process.
  const allowAcceptAttempt = createAttemptLimiter(options?.acceptLimit ?? acceptAttemptLimit(nodeEnv()))
  const auth = betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    session: {
      // A refresh would write seven days and set a second cookie. The row's
      // expires_at is the cap, so a read must not move it (ADR-0057).
      disableSessionRefresh: true,
    },
    disabledPaths,
    emailAndPassword: {
      enabled: true,
      // Decision 3.10.2026: no public signup. The operator script creates the admin.
      disableSignUp: true,
      // The same numbers the accept, change, and reset forms check.
      minPasswordLength: passwordLengthLimits.minPasswordLength,
      maxPasswordLength: passwordLengthLimits.maxPasswordLength,
      // Sixty minutes. A new request does not cancel an older link.
      resetPasswordTokenExpiresIn: RESET_PASSWORD_TOKEN_SECONDS,
      // Every session of the account, including this browser when it is theirs.
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, token }) {
        // Better Auth awaits this callback. Return before eligibility, the
        // hourly limit, and the send, so every address answers together.
        queuePasswordReset({
          pool,
          mailer: options?.mailer,
          logger: options?.logger ?? getLogger(),
          allowResetMail,
          baseURL: env.BETTER_AUTH_URL,
          userId: user.id,
          token,
        })
      },
      async onPasswordReset({ user }) {
        const logger = options?.logger ?? getLogger()
        const userId = user.id
        logger.info({ event: 'auth.password_reset', userId })
        try {
          // The used token is already consumed. This drops the older ones.
          await deleteRemainingResetTokens(pool, userId)
        }
        catch {
          // The password is saved. A leftover link expires in 60 minutes.
        }
        try {
          const account = await passwordMailAccount(pool, userId)
          // Not awaited, and not counted by the reset-mail limit.
          queuePasswordChangedMail(options?.mailer, logger, userId, account)
        }
        catch {
          queuePasswordChangedMail(undefined, logger, userId, null)
        }
      },
    },
    // Tests pass the production rule. The app uses NODE_ENV, which is off in test.
    rateLimit: options?.rateLimit ?? signInRateLimit(nodeEnv()),
    advanced: {
      useSecureCookies: secureCookies,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
      },
      // Better Auth skips origin/CSRF when NODE_ENV is test unless this is
      // set. Development and production already check. The RLS suite uses
      // NODE_ENV=test, so leave the check on so sign-out stays origin-bound.
      disableOriginCheck: false,
      // Empty leaves the single-address header rule. A set list is what
      // lets the sign-in limit see the client behind the proxy (ADR-0072).
      ipAddress: {
        trustedProxies,
      },
      database: {
        // Organization id is text, and app.current_tenant_id() is a uuid.
        generateId: () => crypto.randomUUID(),
      },
    },
    // The override key is the identifier Better Auth builds. The hasher
    // stores reset-password-hash: so the plain fallback cannot replay the row.
    verification: {
      storeIdentifier: {
        default: 'plain',
        overrides: {
          [RESET_PASSWORD_IDENTIFIER_PREFIX]: {
            hash: hashResetPasswordIdentifier,
          },
        },
      },
    },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema,
    }),
    user: {
      additionalFields: {
        locale: {
          type: 'string',
          required: false,
          // The shell writes hr or en through POST /api/locale, not this body.
          input: false,
        },
      },
    },
    hooks: {
      // Before the hash. Length stays with Better Auth, so a short password
      // keeps that message. A common password that already fits is refused
      // here, and nothing is written. The message does not include it.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/change-password' && ctx.path !== '/reset-password')
          return
        const parsed = z.object({ newPassword: z.string() }).safeParse(ctx.body)
        if (!parsed.success)
          return
        const next = parsed.data.newPassword
        if (passwordLengthRule(next, passwordLengthLimits) !== null)
          return
        if (commonPasswordRule(next) === null)
          return
        throw APIError.from('BAD_REQUEST', {
          message: commonPasswordRefusal,
          code: commonPasswordCode,
        })
      }),
      // The password is already saved. This only notices the account.
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/change-password') {
          const returned = ctx.context.returned
          if (returned == null || isAPIError(returned))
            return
          const session = z.object({
            user: z.object({ id: z.string().min(1) }),
          }).safeParse(ctx.context.session)
          if (!session.success)
            return
          const userId = session.data.user.id
          let logger = options?.logger
          if (!logger) {
            try {
              logger = getLogger()
            }
            catch {
              logger = undefined
            }
          }
          try {
            // A password change is a fresh session for the gate (ADR-0056).
            // The company stays on this session row unless it is cleared, and
            // nothing on the user remembers it. A missing logger must not
            // keep the company or fail the saved change.
            await pool.query(
              'update auth.session set active_organization_id = null where user_id = $1',
              [userId],
            )
          }
          catch {
            logger?.error({ event: 'auth.password_changed_tenant_clear_failed', userId })
          }
          if (!logger)
            return
          try {
            const account = await passwordMailAccount(pool, userId)
            noticePasswordChanged(options?.mailer, logger, userId, account)
          }
          catch {
            // The lookup failed after the password was saved. Say so without
            // the address, and do not fail the change.
            noticePasswordChanged(undefined, logger, userId, null)
          }
          return
        }
        if (ctx.path !== '/reset-password')
          return
        const returned = ctx.context.returned
        if (returned == null || isAPIError(returned))
          return
        // The token decides the account. This cookie may belong to someone
        // else on a shared browser, and that session has to end too.
        const presented = await sessionToken(ctx)
        if (!presented)
          return
        await pool.query('delete from auth.session where token = $1', [presented])
      }),
    },
    databaseHooks: {
      session: {
        create: {
          // The row's expires_at is what getSession honours. A platform
          // owner stays at eight hours. A member stays inside twelve, or
          // sixteen for a Driver. The trigger is the backstop.
          before: async (session, context) => capSession(pool, session, context),
        },
        update: {
          // A refresh must not stretch a session out to seven days.
          before: async (session, context) => capSession(pool, session, context),
        },
      },
    },
    plugins: [
      organizationPlugin({
        // The person who opens a Tenant is its admin, not an owner.
        creatorRole: 'admin',
        // Only the operator script creates Tenants (via SQL, so unaffected).
        allowUserToCreateOrganization: false,
        // Roles are built with the default access controller. Passing that
        // controller again makes the plugin option type reject it.
        roles: organizationRoles,
        invitationExpiresIn: invitationExpiresInSeconds,
        // generateId is a function, so Better Auth would treat invitation
        // ids as predictable and demand a verified email. The ids are still
        // random UUIDs. The accept route stores email_verified for the new user.
        requireEmailVerificationOnInvitation: false,
        organizationHooks: {
          beforeCreateInvitation: async ({ invitation: pending }) => {
            if (!tenantRoleSchema.safeParse(pending.role).success)
              throw new APIError('BAD_REQUEST', { message: 'Role is not valid.' })
          },
        },
        // No sendInvitationEmail. The invite call writes an outbox entry and
        // the outbox sends it, so a failed send is retried (ADR-0045).
      }),
    ],
  })
  // disabledPaths matches exact paths, so the token callback cannot be listed.
  // The page posts the token. This GET must not redeem it.
  const handleRequest = auth.handler.bind(auth)
  auth.handler = (request: Request) => {
    if (isResetPasswordCallback(request))
      return Promise.resolve(new Response(null, { status: 404 }))
    return handleRequest(request)
  }
  return {
    auth,
    authPool: pool,
    baseURL: env.BETTER_AUTH_URL,
    trustedProxies,
    allowAcceptAttempt,
    close: () => pool.end(),
    /**
     * Drops one session row. The cap refuses the next use by deleting it,
     * so a later getSession cannot honour a still-future expires_at.
     */
    async deleteSession(id: string): Promise<void> {
      await pool.query('delete from auth.session where id = $1', [id])
    },
    async invitationById(id: string): Promise<InvitationRecord | null> {
      const result = await pool.query(
        `select id, email, role, status, expires_at, organization_id
         from auth.invitation where id = $1`,
        [id],
      )
      const row = invitationRow.safeParse(result.rows[0])
      if (!row.success)
        return null
      return {
        id: row.data.id,
        email: row.data.email,
        role: row.data.role,
        status: row.data.status,
        expiresAt: row.data.expires_at,
        organizationId: row.data.organization_id,
      }
    },
    /**
     * The invitation as its mail needs it, limited to one Tenant. The
     * caller passes the Tenant from the session or the job envelope.
     * The email and the id are bearer material. Do not log the result.
     */
    async invitationForMail(organizationId: string, id: string): Promise<InvitationForMailRecord | null> {
      const result = await pool.query(
        `select i.email, i.role, i.status, i.expires_at, o.name as tenant_name
         from auth.invitation as i
         join auth.organization as o on o.id = i.organization_id
         where i.id = $1 and i.organization_id = $2`,
        [id, organizationId],
      )
      const row = invitationForMailRow.safeParse(result.rows[0])
      if (!row.success)
        return null
      return {
        email: row.data.email,
        role: row.data.role,
        status: row.data.status,
        expiresAt: row.data.expires_at,
        tenantName: row.data.tenant_name,
      }
    },
    /**
     * Invitee addresses for the Home failed-mail block, keyed by invitation id.
     * The caller passes ids its tenant session already listed, so another
     * Tenant's invitations are not here. Do not log the result.
     */
    async invitationEmailsById(organizationId: string, ids: readonly string[]): Promise<Map<string, string>> {
      if (ids.length === 0)
        return new Map()
      const result = await pool.query(
        'select id, email from auth.invitation where organization_id = $1 and id = any($2::text[])',
        [organizationId, ids],
      )
      const rows = z.array(z.object({ id: z.string(), email: z.string().min(1) })).parse(result.rows)
      return new Map(rows.map(row => [row.id, row.email]))
    },
    async userIdByEmail(email: string): Promise<string | null> {
      const result = await pool.query(
        'select id from auth."user" where lower(email) = $1',
        [email.toLowerCase()],
      )
      const row = z.object({ id: z.string() }).safeParse(result.rows[0])
      return row.success ? row.data.id : null
    },
    /**
     * The sign-in address for one account. The auth role reads auth.user.
     * The app role does not. Callers copy the value onto a Driver row.
     */
    async emailByUserId(userId: string): Promise<string | null> {
      const result = await pool.query(
        'select email from auth."user" where id = $1',
        [userId],
      )
      const row = z.object({ email: z.string().min(1) }).safeParse(result.rows[0])
      return row.success ? row.data.email : null
    },
    /**
     * Sign-in addresses for the Članovi table. The caller passes user ids the
     * tenant session already listed, so another Tenant's members are not here.
     * The app role cannot read auth.user. Do not log the result.
     */
    async emailsByUserId(userIds: readonly string[]): Promise<Map<string, string>> {
      if (userIds.length === 0)
        return new Map()
      const result = await pool.query(
        'select id, email from auth."user" where id = any($1::text[])',
        [userIds],
      )
      const rows = z.array(z.object({
        id: z.string(),
        email: z.string().min(1),
      })).parse(result.rows)
      return new Map(rows.map(row => [row.id, row.email]))
    },
    /**
     * The signed-in account's own name and email, for the profile menu.
     * Callers must not write either value to a log or an audit entry.
     */
    async accountIdentity(userId: string): Promise<{ name: string, email: string }> {
      const result = await pool.query(
        'select name, email from auth."user" where id = $1',
        [userId],
      )
      const row = z.object({
        name: z.string().min(1),
        email: z.string().min(1),
      }).safeParse(result.rows[0])
      if (!row.success)
        throw new Error('Account identity is missing.')
      return { name: row.data.name, email: row.data.email }
    },
    /**
     * Same credential shape as the operator script. email_verified is true
     * because the invitation id is the proof of the mailbox.
     */
    async insertInvitedUser(input: { email: string, name: string, password: string }): Promise<string> {
      const passwordHash = await hashPassword(input.password)
      const userId = crypto.randomUUID()
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query(
          `insert into auth."user" (id, name, email, email_verified, created_at, updated_at)
           values ($1, $2, $3, true, now(), now())`,
          [userId, input.name, input.email.toLowerCase()],
        )
        await client.query(
          `insert into auth.account (id, account_id, provider_id, user_id, password, created_at, updated_at)
           values ($1, $2, 'credential', $2, $3, now(), now())`,
          [crypto.randomUUID(), userId, passwordHash],
        )
        await client.query('commit')
        return userId
      }
      catch (error) {
        await client.query('rollback')
        throw error
      }
      finally {
        client.release()
      }
    },
    async deleteUser(userId: string): Promise<void> {
      await pool.query('delete from auth."user" where id = $1', [userId])
    },
    /**
     * The name only. The email stays on auth.user, which this query does not read.
     */
    async organizationName(organizationId: string): Promise<string> {
      const result = await pool.query(
        'select name from auth.organization where id = $1',
        [organizationId],
      )
      const row = z.object({ name: z.string().min(1) }).safeParse(result.rows[0])
      if (!row.success)
        throw new Error('Tenant name is missing.')
      return row.data.name
    },
    /**
     * Null until the user chooses. The email is not selected.
     */
    async userLocale(userId: string): Promise<string | null> {
      const result = await pool.query(
        'select locale from auth."user" where id = $1',
        [userId],
      )
      const row = z.object({ locale: z.string().nullable() }).safeParse(result.rows[0])
      if (!row.success)
        throw new Error('User locale is missing.')
      return row.data.locale
    },
    async setUserLocale(userId: string, locale: 'hr' | 'en'): Promise<void> {
      const result = await pool.query(
        'update auth."user" set locale = $1, updated_at = now() where id = $2',
        [locale, userId],
      )
      if ((result.rowCount ?? 0) !== 1)
        throw new Error('User locale was not saved.')
    },
    /**
     * Memberships only: organization id and role. The email stays on auth.user.
     * This pool is the auth role. The app role cannot read this table.
     */
    /**
     * The grant is the row. Selecting user_id is the only column this role has.
     */
    async isSuperadmin(userId: string): Promise<boolean> {
      const result = await pool.query(
        'select user_id from platform.superadmin where user_id = $1',
        [userId],
      )
      return (result.rowCount ?? 0) > 0
    },
    /**
     * A row means the firm is deactivated. organization_id is the only column
     * this role may read. The check does not open schema app.
     */
    async organizationSuspended(organizationId: string): Promise<boolean> {
      const result = await pool.query(
        'select organization_id from platform.tenant_account where organization_id = $1',
        [organizationId],
      )
      return (result.rowCount ?? 0) > 0
    },
    async memberships(userId: string): Promise<Membership[]> {
      const result = await pool.query(
        'select organization_id, role from auth.member where user_id = $1',
        [userId],
      )
      return z.array(membershipRow).parse(result.rows).map(row => ({
        organizationId: row.organization_id,
        role: row.role,
      }))
    },
  }
}

export type AuthHandle = ReturnType<typeof createAuth>

/**
 * Better Auth's reset callback puts the token in the path. The page uses
 * the hash instead, and this GET is not a way to redeem the token.
 */
function isResetPasswordCallback(request: Request): boolean {
  if (request.method !== 'GET')
    return false
  try {
    return /\/reset-password\/[^/]+$/.test(new URL(request.url).pathname)
  }
  catch {
    return false
  }
}
