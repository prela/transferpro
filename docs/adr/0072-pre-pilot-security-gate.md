# Pre-pilot security gate: trusted proxies, common passwords, and a baseline CSP

Status: accepted

The owner confirmed the decisions on 15 December 2026, in the grill of step 34 of #206, the pre-pilot security gate. This record holds the three decisions of that gate that change how the app behaves at sign-in and in the browser. The rule that every exported loader takes the actor, with narrow worker-only loaders, is in ADR-0050 and is not repeated here. The refusals at boot are a note in ADR-0043. The rule for what blocks the pilot lives in the gate report, `docs/security/pre-pilot-gate.md`. ADR-0019, ADR-0042, ADR-0044, ADR-0052, and ADR-0057 stand.

## Context

The gate measures the v1 surface against OWASP ASVS 5.0 Level 1. Three findings touch sign-in and the browser.

**The client IP behind the proxy.** The production sign-in limit is 3 requests per 10 seconds on `/sign-in/email`, and changing it needs an ADR (`docs/agents/working-rules.md`, Sign-in). The auth library (ADR-0001) keys its limits by client IP. It reads that IP from `X-Forwarded-For` only when the header holds exactly one address. With no trusted proxies configured, every other request falls into one shared bucket per path, and the library logs a warning once. Invitation accept has its own limit of 3 per 10 seconds, kept in the process, and it reads the socket address, which behind the reverse proxy is the proxy's. Every counter lives in memory, so it resets on a restart and is not shared between instances (ADR-0042).

**Common passwords.** A password is 8 to 128 characters (`shared/invitation.ts`), and nothing else is checked. ASVS 5.0 Level 1 asks that a password being set is checked against at least the 3,000 most common passwords.

**Headers.** The app sends no security header: no Content-Security-Policy, Strict-Transport-Security, `frame-ancestors`, `X-Content-Type-Options`, or Permissions-Policy. ADR-0052 needs `strict-origin-when-cross-origin`, because the map embed's key is restricted by referrer. The app renders on the server, Nuxt writes an inline config script, and color mode writes an inline script in `<head>`. A script policy without `'unsafe-inline'` therefore needs a fresh nonce on every response. No screen renders raw HTML.

The alternatives were: accepting the shared bucket for the pilot; an optional proxy list with a boot warning; proxy ranges written into the repo; a breached-password service called over the network; a second factor for the Superadmin; headers set at the reverse proxy outside the repo; no headers for the pilot; a strict nonce-based CSP before the pilot; and the strict policy in report-only mode beside the baseline.

## Decision

### The client IP behind the proxy

We will add `TRUSTED_PROXIES` to the app env: a comma-separated list of IP addresses or CIDR ranges, parsed with Zod at boot. It is required when `NODE_ENV` is `production`, so preview needs it as well as production. An invalid entry fails boot, and the message does not include the value. The owner sets the value per environment.

The auth library's trusted proxies take that list, so its limits key on the real client IP. Invitation accept keys its limit on the same resolved client IP. The numbers do not change: 3 per 10 seconds on email sign-in and on invitation accept, and the library's own defaults elsewhere.

The app runs as one instance while the counters live in memory. That is a deploy constraint. A second instance first needs a shared store for the counters, and a new record.

On preview, the owner checks that the library's shared-bucket warning never appears in the logs. That check is on the owner's preview checklist with planned row 33b of #206.

### Common passwords

We will refuse a password that is on a list of the 10,000 most common passwords. The list comes from a public source with a permissive licence. It ships in the repo, with its licence beside it, and nothing calls an outside service. The comparison ignores case.

The check runs wherever a password is set: invitation accept, password change, password reset, and the operator scripts `tenant:create`, `superadmin:create`, and `superadmin:password`. A refused password gets one message, in Croatian and English, that does not repeat the password. The length rule stays as it is. Existing passwords are not checked again, and no reset is forced.

The Superadmin still has no second factor, and platform routes still have no rate limit, for the pilot (ADR-0019).

### Headers and the baseline CSP

The app sends the headers itself, so preview and production match, and a test pins them:

- `Strict-Transport-Security` with a `max-age` of one year, without preload.
- `X-Content-Type-Options: nosniff`.
- `Referrer-Policy: strict-origin-when-cross-origin` (ADR-0052).
- A `Permissions-Policy` that turns off the camera, the microphone, and geolocation. The app uses none of them.
- An enforced Content-Security-Policy: `default-src 'self'`; `script-src 'self' 'unsafe-inline'`; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data:`; `connect-src 'self'`, plus the error tracker's host when a DSN is set; `frame-src` the map embed's origin only; `frame-ancestors 'none'`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `worker-src 'self'`.

The CSP allows `'unsafe-inline'` because of the inline scripts above. A nonce on every server render needs a new dependency or a Nitro plugin of our own, and no screen renders raw HTML, so the injection it would stop has a small surface. A strict nonce-based CSP is post-v1.

## Consequences

Preview and production do not boot until `TRUSTED_PROXIES` is set. A range that is too narrow sends sign-ins back to the shared bucket. A range that is too wide lets a client choose its own IP for the limits. The preview check catches the first case. The second is the owner's to set right.

A person who picks a common password is refused and picks another. The list covers common passwords in general, not ones that are only common in one language.

The CSP blocks outside scripts, framing of the app, and plugins. It does not stop an inline script injected into a page. A new outside origin, such as another map or error-tracking host, fails in the browser until the policy names it.
