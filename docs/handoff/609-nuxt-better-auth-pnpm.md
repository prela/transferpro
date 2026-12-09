# 609 Nuxt 4.7.1, Vue 3.5.47, Better Auth 1.7.30, pnpm 12.28.0

Out of scope: Better Auth 1.8.0-beta, experimental Nitro v3, runtimeConfig Standard Schema, adding `vite` to `package.json`, Coolify, Docker Engine, and any other direct dependency.

## Decisions

- Nuxt is `^4.7.1`. The lockfile resolves `nuxt@4.7.1`. `nitropack@2.14.0` comes through `@nuxt/nitro-server@4.7.1`. It is not a direct dependency. One nitropack version is installed. `@nuxt/nitro-v3-server@4.7.1` is on the tree; `experimental.nitro` is unset, so Nitro v3 stays off.
- Vue is `^3.5.46` in `package.json`. The single-copy override moves from 3.5.45 to 3.5.47, and the lockfile resolves `vue@3.5.47`.
- Better Auth and `@better-auth/drizzle-adapter` are `^1.7.30`. The lockfile resolves both at 1.7.30. Direct `@better-auth/*` transitives move with that line. No Drizzle migration. Not 1.8.0-beta.
- pnpm is `12.28.0` in `packageManager`, `engines.pnpm` (`>=12.28.0 <13`), and every CI `pnpm/action-setup` pin. `lockfile.format` stays at lockfile 9.0. `projectScopedOptionalPeers` stays unset.
- Vite is not a direct dependency. `>=8.3.3` rewrote Nuxt's `^8.4.0` peer and kept 8.3.6. The override is `^8.4.2` so one copy is `vite@8.4.2` (latest 8.x on 9.12.2026) and the GHSA-587h-7wmj-h5pm floor stays above 8.3.3.
- `pnpm install` on 12.28.0 warned that `auditConfig` is ignored in pnpm 13. The GHSA list moved to `audit.ignore`. `docs/agents/working-rules.md` names that key. `allowBuilds`, `overrides`, and `trustPolicy` were not flagged.
- Age-gate excludes roll to Better Auth 1.7.30, pnpm 12.28.0, Nuxt 4.7.1, Vue 3.5.47, and Vite 8.4.2. Drop each line once that version installs without an exclude.
- `pnpm audit --audit-level=high` after the bump reported High/Critical on vue-i18n `<11.4.19` (GHSA-9qc3-h48f-7h96), `tar` 7.x via nitropack (GHSA-7c32-79xj-j3jp and siblings), and `cross-spawn` `<7.1.0` (GHSA-ghv9-86vm-4v8m). Overrides are `>=11.4.19`, `tar: ^8.0.2`, and `cross-spawn: ^7.1.0` (7.1.2 still clears the advisory; 8.0.0 is a new major). The lockfile resolves `vue-i18n@11.4.27`, `tar@8.1.5`, and `cross-spawn@7.1.2`. The unused `launch-editor` override is gone (DevTools is not bundled). Nuxt 4.7.1 does not install `@nuxt/devtools` / `simple-git` / `argv-parser`, so those four GHSAs left `audit.ignore`. `GHSA-vfj7-8cjw-p6xm` (braces, withdrawn, no patched release) stays.
- `vue-router@5.6.1` remains beside the app's `5.3.1` because Nuxt depends on `vue-router@^5.4.0`. This slice does not change the `vue-router` range.

## Better Auth 1.7.21–1.7.30 checks

1. **Non-unique update.** Email uniqueness is still the `auth.user` unique constraint. No custom `updateUser` path. Existing member and invitation tests cover the same insert/update shape.
2. **Password reset outbox and cookie.** `password-reset.rls.test.ts` still expects one mailed link per request, hashed identifiers, and the session cookie gone after a successful reset (`revokeSessionsOnPasswordReset` and the `/reset-password` after-hook).
3. **databaseHooks after commit.** Session cap hooks stay `databaseHooks.session.create|update.before`. They run before the row write. There is no `after` database hook.
4. **SIWE / auth migrate / createAuthClient / deferSessionRefresh.** Not used. Repo grep has no `siwe`, `createAuthClient`, or `deferSessionRefresh`. Session refresh is `disableSessionRefresh: true`.
5. **Session e2e.** `e2e/auth.spec.ts` asserts sign-out leaves no `session_token` cookie. `e2e/session-lifetime.spec.ts` ages the row past the cap and expects the sign-in screen.
6. **oauth-provider / requireMcpAuth / oauthProviderResourceClient / jwksUrl / DPoP.** Not used. No `@better-auth/oauth-provider` in the lockfile. Repo grep has no `requireMcpAuth`, `jwksUrl`, or `oauthProvider`.
7. **`pnpm why better-call`.** One copy: `better-call@1.4.6`.
8. **Expired verification cleanup (at most once/min).** Password reset still works. Check 10 covers lookup of an expired token.
9. **JWT plugin `getJwks`.** Not used. Repo grep has no `getJwks` and no `better-auth/plugins/jwt`.
10. **Expired verification on lookup.** `password-reset.rls.test.ts` inserts an expired `reset-password:` row and expects 400, then signs in with the previous password.
11. **2FA.** Not used. No `twoFactor` plugin. `getAccountFields` is unused (no social providers).
12. **oauth-provider JWKS / originBoundFields.** Not used. See check 6. `trustedOrigins` is unset.
13. **`/sign-in/anonymous` origin.** Anonymous sign-in is not used. Repo grep has no `anonymous` auth path.
14. **Body-less routes 400 not 500.** Better Auth 1.7.27 (#12805) accepts a body-less POST such as `/sign-out` (empty stream, no Content-Type) instead of 415. Origin check still returns 403 INVALID_ORIGIN for a cookie plus an untrusted Origin. `createAuth` sets `advanced.disableOriginCheck: false` so Vitest (`NODE_ENV=test`) does not skip that check. `tenant-session.rls.test.ts` asserts that a cross-origin body-less sign-out does not clear the session, and that the page-style `body: {}` POST still does. The 500s in e2e are mocked sign-out/API failures.
22. **revoke-session success.** Sessions are Postgres rows. `secondaryStorage` is unset. Admin plugin is not enabled. Existing reset/sign-out tests delete the row. OTP plugins are not used.
23. **`updateVerificationByIdentifier` / `createVerificationValue`.** Not used. Repo grep has no either name. `oneTap` is not used.

## pnpm 12.22.0–12.28.0 checks

- **minimumReleaseAge / trustPolicy.** `pnpm install --frozen-lockfile` reports `Lockfile passes supply-chain policies`. `trustPolicy` stays `no-downgrade`.
- **15. Frozen lockfile after platform-variant removal.** Lockfile regenerated with pnpm 12.28.0. Frozen install passes.
- **16. blockExoticSubdeps.** Install passes. No `file:` / `link:` registry deps.
- **24. Invalid package.json name.** Frozen install passes. `allowBuilds` still runs `esbuild` and `vue-demi`.
- **27. Unnamed tarball/git deps.** No `git+`, `github:`, or `file:*.tgz` in `package.json` or `pnpm-lock.yaml`.
- **28. ERR_PNPM_MISSING_PACKAGE_NAME.** Frozen install on 12.28.0 passes.
- **29. pnpm-workspace.yaml deprecation.** `auditConfig` moved to `audit.ignore`. A later install printed no workspace-setting deprecation. Unused override warning remains for `@intlify/vue-i18n-core` (kept as the vue-i18n High floor).

## Nuxt 4.7.0 / 4.7.1 checks

17. **`_payload.json` cache.** `nuxt.config.ts` `routeRules` only set headers on `/manifest.webmanifest` and `/sw.js`. There is no `cache`, `swr`, or `isr` rule, and no authenticated page payload is cached.
18. **Encoded slashes on catch-all.** No `app/pages/[...slug]` route. The only catch-all is `server/api/auth/[...all].ts` (Better Auth). Existing auth tests cover that handler.
19. **Dev runtime config on untrusted networks.** Fixed by the bump. Dev remains `localhost:3000`.
20. **Nuxt DevTools.** Not used. `@nuxt/devtools` is not a dependency. The unused `launch-editor` override was removed.
21. **Build, unit, e2e, CI.** See the PR. `pnpm why vue` is one copy (`vue@3.5.47`). `pnpm why vite` is one copy (`vite@8.4.2`). Experimental Nitro v3 is not enabled.
30. **Office `$fetch` snapshot.** Nuxt 4.7.1 replaced `export const $fetch = globalThis.$fetch` with `fetch.client.mjs` (`globalThis.$fetch ||= ofetch.create(...)`) and a `fetch.mjs` re-export. `office-fetch-live` rewrites those templates so auto-imported `$fetch` still follows the expected-tenant plugin. The client build still fails when the captured strings are gone.

## Verification

- Lockfile written by pnpm 12.28.0. Supply-chain check passed. Direct ranges other than Nuxt, Vue, Better Auth, and the drizzle adapter are unchanged except the security overrides above.
- `pnpm audit --audit-level=high` exited 0. Remaining findings are below high.
- After the bump, `e2e/driver-rides.spec.ts` meet-sign fit failed: Chromium `scrollHeight` is ~7px above `clientHeight` at 132px `leading-tight` (glyph ink past the line box). `DriverTabla` now sizes the sign to `scrollHeight` when it already fits the frame. The e2e assertion is unchanged.
