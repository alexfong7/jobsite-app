# Runbook: backups and restore

There are two independent layers, so a single failure at either provider is not fatal:

| Layer | What | Where | Kept |
|---|---|---|---|
| Provider | Render Postgres daily backups and point-in-time recovery (PITR) | Render | 3 days on the Hobby workspace plan, 7 on Pro (check your plan) |
| Ours | Encrypted `pg_dump` of the whole database, daily 03:17 Pacific | Backblaze B2 backups bucket (Object Lock 30 days) | ~35 days (lifecycle rule) |

Files (photos, receipts, documents) live in the B2 files bucket. Overwritten or deleted versions stay recoverable for
30 days (lifecycle "keep prior versions"). A copy in a second region is a production item (needs approval).

## What a backup contains

- `db/YYYY/MM/DD/<time>.dump.enc`: PostgreSQL custom-format dump, encrypted with AES-256-GCM. The key is derived
  with HKDF-SHA256 from `BACKUP_ENCRYPTION_KEY` and a random salt per file. Any change to the file makes decryption fail.
- `<same>.manifest.json`: SHA-256 of the encrypted file, size, applied migrations, and row counts for every table.
  It contains no customer data.

The dump reads every company's rows. Row-level security is normally enforced on the table owner too (FORCE),
so during the dump the owner enforcement is lifted and put back afterwards. The app's own role is never affected,
because its row security stays on the whole time. An interrupted backup is repaired by the next one, and
the pre-deploy security check fails if owner enforcement is ever left off.

## Checks that run automatically

- **Every deploy** (`ops predeploy`): app role, migrations, company-isolation check, storage self-test.
- **Weekly restore drill** (Sunday, `ops restore-drill`). It downloads the newest backup, checks its hash and decrypts it.
  Then it restores into a scratch database `<db>_restore_drill`, compares row counts with the manifest, runs the security
  check as the app role, and drops the scratch database. A failure shows as a failed cron run (Render emails you
  if notifications are on).

## Restoring (incident)

Decide first which layer to use:

- **Recent mistake, within the PITR window:** use Render **Recovery** on the database (dashboard → database → Recovery).
  This creates a *new* database at a chosen moment. Then point the services at it: update the `DATABASE_ADMIN_URL`
  link in the Blueprint, or the env var, and redeploy. The pre-deploy security check runs on it.
- **Older, or Render itself unavailable:** restore our encrypted backup into a new, empty database. This works on any
  PostgreSQL 16, at Render or elsewhere.

### Restore from our backup

1. Create a new empty PostgreSQL 16 database (Render: New → Postgres, same region).
2. In the Render shell of the web service (or any machine with the image), set:
   - `RESTORE_TARGET_URL`: owner connection string of the **new** database
   - `RESTORE_TARGET_APP_URL` (optional): the app role's connection to it
3. Run `node dist/ops.mjs restore`. Add `--key db/2026/12/18/....dump.enc` to pick a specific backup; the newest is the default.
   - The tool refuses to restore into a database that has tables. It also refuses the live database.
   - It checks the hash, decrypts, restores in a single transaction, compares row counts and re-applies owner enforcement.
4. Switch the services to the new database and deploy. The pre-deploy security check must pass.
5. Files need no restore unless they were deleted. Recover deleted versions in B2 (bucket → Browse files → show hidden).

Local rehearsal of all of this: `scripts/rehearsal.sh up && scripts/rehearsal.sh backup && scripts/rehearsal.sh drill`.

## Limits

- One upload per backup, so up to 5 GB per dump. Past that, switch the upload to multipart; the format stays the same.
- If `BACKUP_ENCRYPTION_KEY` is lost, our backups cannot be read. Keep it in the password manager, and change it
  only together with a fresh backup.
- If Render's database user cannot create databases, the drill says so. In that case run `restore` into a separate
  database instead.
