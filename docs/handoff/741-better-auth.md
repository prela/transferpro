# 741 Better Auth 1.7.31

Out of scope: Better Auth 1.8 beta, Node, pnpm, Nuxt, Coolify, Docker Engine, and any other direct dependency.

## Decisions

- Better Auth and `@better-auth/drizzle-adapter` are `^1.7.31`. The lockfile resolves both at 1.7.31. Direct `@better-auth/*` transitives move with that line. `@better-auth/utils` moves from 0.5.2 to 0.5.3 as a transitive of that line. `better-call` stays `1.4.6`. No Drizzle migration. Not 1.8.0-beta.
- Age-gate excludes roll from Better Auth 1.7.30 to 1.7.31. Drop each line once that version installs without an exclude.
- `trustPolicy` stays `no-downgrade`. `pnpm update` reported that the lockfile passes supply-chain policies.

## Better Auth 1.7.31 checks

1. **Session under SSR.** The app does not call Better Auth `useSession()` or `createAuthClient`. Pages and middleware read `GET /api/session` through `useSessionShell` / `readTenantSession` (`app/composables/session-shell.ts`). Sign-in and sign-out stay in `e2e/auth.spec.ts`. An expired session stays on the sign-in screen in `e2e/session-lifetime.spec.ts` (a held Driver session aged past the cap, then the Ride is marked done).
2. **Cookie cache.** `createAuth` does not set `session.cookieCache`. Production sign-in still expects `__Secure-`, `Secure`, `HttpOnly`, and `SameSite=Lax` (`tenant-session.rls.test.ts`). Invitation accept still expects `HttpOnly` and `SameSite=Lax` (`invitation.rls.test.ts`). Session read after sign-in is the existing shell.
3. **Adapter filters.** Not used. Repo grep has no `starts_with` or `ends_with`. No Better Auth adapter `contains` operator. No `adapter.findMany` and no `findMany` with `select`. Auth reads go through `auth.api` and SQL on the auth pool, not through those adapter filters.
4. **captcha, JWT, API key, oauth-provider, SCIM.** Not used. The only Better Auth plugin import is `organization` (`server/modules/tenancy/infrastructure/auth.ts`) and `defaultAc` (`tenant-roles.ts`). Repo grep has no `jwt(`, `getJwks`, `oauthProvider`, `requireMcpAuth`, or `@better-auth/jwt|api-key|oauth-provider|scim|captcha`. The lockfile has none of those plugin packages. `apiKey` hits are Maps and mailer credentials, not the Better Auth plugin. The captcha regex in `arrivals-page.ts` is a flight-status page check.
5. **`pnpm why better-call`.** One copy: `better-call@1.4.6`.

The Vue SSR `useSession()` leak (#12866), compact cookie-cache exact match (#13182), drizzle LIKE wildcards (#12935), `findMany` `select` (#13301), and 3072-bit JWT keys do not change this app's call path. They still land with the bump.

## Verification

- Lockfile written by pnpm 12.28.0. Direct ranges other than Better Auth and the drizzle adapter are unchanged.
- `pnpm audit --audit-level=high` exited 0. Remaining findings are below high.
- No tests added, weakened, or removed. Existing session, cookie, and auth tests cover the bump.

## Code review

## Standards

No hard documented-standard breaches. `pnpm-lock.yaml` skipped (generated). The bump follows the #609 pattern: ranges, lockfile resolution, and age-gate excludes move together. Shotgun Surgery / Duplicated Code of the pin across `package.json` and `pnpm-workspace.yaml` is the existing bump shape, not a written-rule breach.

## Spec

Checks 1–5 are recorded above. Ranges stay on 1.7.x. Direct ranges besides Better Auth and the drizzle adapter are unchanged. Conclude still has to run build, lint, typecheck, unit, RLS, e2e, frozen-lockfile, and the Docker image.
