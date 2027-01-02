# Preview deploy

Coolify builds `Dockerfile` from `develop`. The image does not migrate on start. Apply migrations by hand with the owner URL before the new container takes traffic. Then deploy. `GET /api/ready` returns 503 while the database has applied fewer migrations than the journal this build ships, so Coolify keeps the old container on traffic and the deploy shows as failed. The log line is `database is behind the bundled migrations`, with the applied count and the bundled count. That line means the migrate step was skipped. If this build's grant migration is itself unapplied, readiness still returns 503, and the log is the generic readiness failure. A database that has applied more migrations than the image is ready, so a rollback to the previous image still takes traffic. Production uses the same order: migrate with the owner URL, then deploy. Do not put `DATABASE_MIGRATE_URL` on the app container. A push to `develop` runs CI `fast` and `slow` and skips e2e; the full suite, e2e included, ran on the pull request after `ready-to-merge` (`docs/ops/ci.md`).

The process listens on `PORT` at `HOST`. The image sets both. Coolify may set `PORT`. The container health check is `GET /api/ready`. That route returns 200 when the runtime roles can use the database and the applied migrations are not behind the build, and 503 otherwise. It does not require a session. The 503 body does not name a role, a URL, or a table.

Set these names in the preview environment. Values stay in Coolify.

| Name | Required |
| --- | --- |
| `DATABASE_URL` | Yes |
| `AUTH_DATABASE_URL` | Yes |
| `QUEUE_DATABASE_URL` | Yes |
| `PLATFORM_DATABASE_URL` | Yes |
| `BETTER_AUTH_SECRET` | Yes |
| `BETTER_AUTH_URL` | Yes |
| `TRUSTED_PROXIES` | Yes. Comma-separated IP addresses or CIDR ranges. Required because preview runs with `NODE_ENV=production`. Boot refuses to start when it is missing or an entry is invalid, and the message does not repeat the value. Set it before deploying a build that reads it, or preview will not boot. |
| `MAILER` | Yes |
| `RESEND_API_KEY` | Yes on preview |
| `DEPLOY_ENV` | Yes. Set to `preview` |
| `MAIL_ALLOWLIST` | Yes on preview |
| `ALLOW_CONSOLE_MAILER` | Only for a console-only deployment |
| `LOG_LEVEL` | No |
| `MAPS` | No |
| `MAPS_API_KEY` | Only when `MAPS` is `google` |
| `MAPS_EMBED_KEY` | No. Optional with either `MAPS` value. Restrict the key to the Maps Embed API and this environment's origin. |
| `FLIGHT_STATUS` | No. Default `none`. Preview stays on `none`. The airport code and the page address are set only for the live source. See [Flight status](flight-status.md). |
| `INVOICING` | No. `none`, `fake`, or `current`. Default `none`, so the process does not call the current tool. Preview may set `fake` for the rehearsal. Production refuses `fake`. |
| `INVOICING_SECRET_KEY` | When `INVOICING` is not `none`. 32 bytes, base64. Env only. |
| `SENTRY_DSN` | No |
| `SENTRY_RELEASE` | No |
| `HOST` | No |
| `PORT` | No |

`DATABASE_MIGRATE_URL` is not an app variable. Do not put it on the container. Boot refuses to start when it is set.

Every name in the table is runtime only. In Coolify, leave "Available at Buildtime" off. The Dockerfile declares no secret `ARG` or `ENV`. `docker build` must not warn `SecretsUsedInArgOrEnv`.

`nuxi build` does not read `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `AUTH_DATABASE_URL`, `MAPS_API_KEY`, `MAPS_EMBED_KEY`, or `INVOICING_SECRET_KEY`. Boot reads them from the process environment (`parseAppEnv`). Nitro's production build replaces the token `process.env.NODE_ENV` only, not those names. `.dockerignore` excludes `.env`, so a local file is not copied into the build. The server bundle still contains the key strings, because that is how it reads `process.env` at start. The client bundle (`.output/public`) must not. No value is required at build time, so the image does not use a BuildKit secret mount.

`NODE_ENV=production` is set on the runtime stage. It is not a build `ARG` and it is not a secret. `nuxi build` emits a production server without that variable. Do not pass it as a build-arg.

`SENTRY_DSN` is also runtime for the server SDK. `nuxt.config.ts` reads it while the config loads, and a value present then is copied into the client runtime config. Leave it off the build as well.

After a build, this fails if a secret name was declared, if `docker history` records a name or a supplied value, or if a supplied value (or a secret name in the client bundle) is in `.output`. Findings do not print values.

```sh
node scripts/assert-image-secrets.mjs --image <image> --values-file <sentinels.txt>
```

`<sentinels.txt>` is one value per line, at least 8 characters, and is not committed. Omit `--values-file` to check names only.

Preview sets `DEPLOY_ENV` to `preview` (ADR-0043), and `MAILER` to `resend`, `RESEND_API_KEY`, and `MAIL_ALLOWLIST` (ADR-0042). Boot refuses to start when `DEPLOY_ENV` is `preview` and `MAIL_ALLOWLIST` is unset. Only addresses on that list are sent; every other recipient is the console line. `NODE_ENV` stays `production` on preview and on production. Production leaves `DEPLOY_ENV` unset or sets `production`, leaves `MAIL_ALLOWLIST` unset, and sets `MAILER` to `resend` with `RESEND_API_KEY`. When `NODE_ENV` is `production` and `DEPLOY_ENV` is not `preview`, boot also refuses `INVOICING=fake` and a `BETTER_AUTH_URL` that uses `http`. An unset `DEPLOY_ENV` counts as production. Preview may keep both. A deployment that wants console only sets `ALLOW_CONSOLE_MAILER` to `1` and `MAILER` to `console` (ADR-0037).

`TRUSTED_PROXIES` is required wherever `NODE_ENV` is `production`, so preview and production both set it before the new container starts (ADR-0072). Boot refuses to start when it is missing or an entry is invalid. The value stays in the environment, not in the repo.

Run one app instance. The sign-in limit, the invitation-accept limit, and the password-reset mail limit are counters in that process's memory. They are empty after a restart and are not shared with a second instance. A second instance needs a shared store and a new decision (ADR-0072).

Where each secret is kept, who changes it, and the steps after a leak: [Secrets](secrets.md).

## Demo seed

The demo seed never runs against production.

The image has no `scripts/` and does not run the seed. Run it from a local checkout of `develop`, the same way as migrations.

Create a local `.env.seed` and do not commit it. It holds the preview `AUTH_DATABASE_URL` and `DATABASE_MIGRATE_URL`, `DEPLOY_ENV=preview`, `MAILER=console`, an empty `RESEND_API_KEY`, and `DEMO_SEED=1`. `DEMO_SEED_PASSWORD` is optional.

Apply migrations to the preview database first, then run:

```sh
pnpm db:seed:demo
```

That command loads `.env`, then `.env.migrate`, then `.env.seed` when the file exists. A later file overrides an earlier one, so the preview URLs and `MAILER=console` replace the local ones. A name already set in the shell wins over the files. A second run replaces the `demo` Tenant and touches nothing else.

`DEMO_SEED_AREA_NAME`, `DEMO_SEED_AREA_LAT`, `DEMO_SEED_AREA_LNG`, and `DEMO_SEED_AREA_RADIUS_KM` are optional, with optional `DEMO_SEED_AREA_COUNTRY`. Leave them unset, set all four area names, or set only the country. Do not write the values in the repo. The seed does not print them. See `docs/agents/working-rules.md`.

Keep `DEMO_SEED_PASSWORD` only in a password manager. If you leave it unset, the command prints a generated password once. Save it. It must never go into the repo, `.env.example`, an issue, or a pull request.

Verify by signing in on preview as `demo-dispatcher@example.com`, opening the office day list (rides are there and the map shows for the airport and the hotel), then signing in as `demo-driver-a@example.com` at 360px and checking the long ride.

## Owner preview checklist

Planned row 33b of #206 points at this heading.

Run these checks on preview. Preview runs with `NODE_ENV` set to `production`.

1. **Maps keys.** `MAPS_API_KEY` is limited to the Places API (New). `MAPS_EMBED_KEY` is limited to the Maps Embed API and the preview origin. The server key does not leave the server (ADR-0031, ADR-0052). Do not write the origin, or either key, in a ticket.
2. **Shared rate-limit bucket.** After a sign-in, the preview logs do not contain `falling back to a single shared per-path bucket`. That is the auth library's warning that its limits are sharing one bucket (ADR-0072).
3. **Security headers.** A page response includes each of these (ADR-0072):
   - `Strict-Transport-Security` is `max-age=31536000`, with no `includeSubDomains` and no `preload`.
   - `X-Content-Type-Options` is `nosniff`.
   - `Referrer-Policy` is `strict-origin-when-cross-origin`.
   - `Permissions-Policy` is `camera=(), microphone=(), geolocation=()`.
   - `Content-Security-Policy` contains `default-src 'self'`, `script-src 'self' 'unsafe-inline'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data:`, `connect-src 'self'` (and the error-tracker origin when a DSN is set), `frame-src` set to the map embed origin, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, and `worker-src 'self'`.
4. **Session cookie.** After sign-in, the session cookie is `__Secure-better-auth.session_token`. It is `HttpOnly`, `Secure`, and `SameSite=Lax`.
