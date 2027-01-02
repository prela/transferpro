# Secrets

Inventory of every secret, where it is kept, who changes it, and the steps after a leak. The leak runbook follows the inventory.

Names only. No value, host, address, account id, bucket name, or proxy range is written here. Replacing an invoicing token is re-entry by an Admin (ADR-0051). There is no rotation tool.

Secret scanning, push protection, dependency alerts, and security updates are repository settings the owner turns on. This page does not change them, and there is no secret-scanning job.

## Where a secret is kept

- **Hosting platform, per environment.** Preview and production each have their own env. Local is the owner's untracked env file.
- **Owner's local migrate env file.** `.env.migrate`. A preview seed may also copy the preview migrate URL and `AUTH_DATABASE_URL` into the untracked `.env.seed` on that machine. The app container never has `DATABASE_MIGRATE_URL`.
- **Backup job.** A mode `0600` file outside the repo. The app container does not have it. See [Backup and restore](backup-restore.md).
- **Repository Actions secrets.** The registry login used by CI.
- **Database.** The invoicing token, encrypted, one per Tenant.
- **Password manager.** `DEMO_SEED_PASSWORD`.

The owner changes every row except the invoicing token. An Admin re-enters that token. An optional name that an environment leaves unset has nothing to leak.

`MAIL_ALLOWLIST` is a recipient list, not a credential. It stays in the same env as the mail key and is not copied here. Proxy ranges stay in `TRUSTED_PROXIES` and are not copied here.

## Inventory

### Hosting platform env

Kept in that environment's hosting env. Local is the untracked env file. The owner changes each one.

| Name | After a leak |
| --- | --- |
| `DATABASE_URL` | Change that role's password, replace this URL in every environment that has it, and redeploy. |
| `AUTH_DATABASE_URL` | Same as `DATABASE_URL`, for the auth role. Replace a copy in `.env.seed` when a preview seed file has one. |
| `QUEUE_DATABASE_URL` | Same as `DATABASE_URL`, for the queue role. |
| `PLATFORM_DATABASE_URL` | Same as `DATABASE_URL`, for the platform role. |
| `BETTER_AUTH_SECRET` | Set a new secret of at least 32 characters and redeploy. Sessions already issued stop working until the next sign-in. |
| `RESEND_API_KEY` | Revoke the key at the mail provider, set the new key, and redeploy. |
| `MAPS_API_KEY` | Delete the key at the maps provider. Create a new one limited to the Places API (New), set it, and redeploy. The server key does not leave the server (ADR-0052). |
| `MAPS_EMBED_KEY` | Delete the key at the maps provider. Create a new one limited to the Maps Embed API and that environment's origin, set it, and redeploy. Do not write the origin here (ADR-0052). |
| `INVOICING_SECRET_KEY` | Set a new key in each environment that has one, and redeploy. An Admin then re-enters every invoicing token. The old ciphertext cannot be read. There is no tool that rewrites the tokens (ADR-0051). |
| `SENTRY_DSN` | Revoke the DSN at the error tracker, set the new one, and redeploy. The DSN embeds a key. |

### Migrate file

| Name | Kept | Who changes it | After a leak |
| --- | --- | --- | --- |
| `DATABASE_MIGRATE_URL` | The owner's local migrate env file (`.env.migrate`). A preview seed may also copy it into `.env.seed`. Never the app container. | The owner | Change the owner role's password, then replace the URL in `.env.migrate` and in `.env.seed` when that file has it. Do not commit either file. |

### Demo password

| Name | Kept | Who changes it | After a leak |
| --- | --- | --- | --- |
| `DEMO_SEED_PASSWORD` | A password manager. A generated password printed by the seed is this secret: save that print in the password manager. | The owner | Put a new password in the password manager. Set the demo account to it, or run the demo seed again, which replaces the demo Tenant. Never write it in the repo, the example env, an issue, or a pull request. |

### Backup job

Kept in the backup job's env file outside the repo. The owner changes each one. That file also holds the object-store name and origin. Do not copy either into a ticket or this page.

| Name | After a leak |
| --- | --- |
| `BACKUP_DATABASE_URL` | Change that role's password and replace the URL in the backup file. |
| `BACKUP_GPG_PASSPHRASE` | Set a new passphrase in the backup file and in the password manager. Objects already written stay sealed with the old passphrase. Keep the old passphrase until those objects expire (14 days) when they must still be restored. Later backups use the new passphrase. |
| `AWS_ACCESS_KEY_ID` | Revoke the key pair at the object store. Put a new id and a new `AWS_SECRET_ACCESS_KEY` in the backup file. |
| `AWS_SECRET_ACCESS_KEY` | Same as `AWS_ACCESS_KEY_ID`. |
| `RESTORE_DATABASE_URL` | Change that role's password and replace the URL before the next restore. |
| `RESTORE_APP_DATABASE_URL` | Same as `RESTORE_DATABASE_URL`, for the app role of the restore target. |

### CI registry

| Name | Kept | Who changes it | After a leak |
| --- | --- | --- | --- |
| `DOCKERHUB_TOKEN` | Repository Actions secret. | The owner | Revoke the token at the registry and set a new Actions secret. |
| `DOCKERHUB_USERNAME` | Repository Actions secret. The login beside the token. | The owner | Replace it when that login must change. A leaked token is handled on the `DOCKERHUB_TOKEN` row. |

### Invoicing token

| Name | Kept | Who changes it | After a leak |
| --- | --- | --- | --- |
| Invoicing token | Encrypted in the database, one per Tenant, under `INVOICING_SECRET_KEY`. The settings screen shows the last four characters. | An Admin, by re-entering it | Re-enter a new token. If `INVOICING_SECRET_KEY` also leaked, replace that key first, then re-enter every token. Do not put the token in a ticket, a log, or an audit entry (ADR-0051). |

## Leak runbook

Do this for the secret that leaked, then the extra step on its row.

1. Treat the value as public. Do not paste it into chat, a ticket, a pull request, a log, or this page.
2. Replace it only in the place the inventory names.
3. Revoke the old value where the issuer can: the database role's password, the mail provider, the maps provider, the error tracker, the object store, or the registry.
4. Redeploy or restart the process that reads it. The backup job reads its file on the next run.
5. Confirm the process started, and that the boot log does not contain the value.

The invoicing token skips the env replace. The Admin re-enters it, as the row says.

## Weekly dependency updates

`.github/dependabot.yml` opens one weekly pull request for npm and one for the CI actions. Each body still needs `Closes #N` and a completed checklist before it can merge. The text check runs on every pull request, and this page does not turn that check off. After QC passes, the reviewer adds `ready-to-merge` so CI runs e2e on that head, the same as on any other pull request (`docs/ops/ci.md`).
