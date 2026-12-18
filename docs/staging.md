# Staging environment

Staging is a private, hosted copy of BuildTandem for testing on real phones with real sign-in and storage. It uses
test data only, is labelled "Staging · test data only" on every screen, and sends `X-Robots-Tag: noindex`. Company
creation is limited to `ALLOWED_EMAILS`; everyone else needs an invite.

**Status:** defined in `render.yaml` and rehearsed locally. Not deployed: that waits on the founder's approval and
the steps in [founder-checklist.md](founder-checklist.md).

## Shape

```
phone / computer ──https──▶ Render web service (Docker: API + built web app, one origin)
                               │  private network (environment isolation on)
                               ├──▶ Render Postgres 16 (no public access; daily backups + PITR)
                               ├──▶ Backblaze B2 files bucket (private, encrypted; signed links, 15 min)
                               └──▶ WorkOS AuthKit (hosted sign-in pages, staging environment)
Render cron: daily encrypted backup → B2 backups bucket (Object Lock) · weekly restore drill
```

- **One image** (`Dockerfile`) runs the web service and both cron jobs. It is Ubuntu 24.04 with the PostgreSQL 16 client,
  the Node binary checked against nodejs.org's published checksum, and runs as a non-root user.
- **Deploys are manual** (`autoDeployTrigger: off`). Before a new version goes live, `ops predeploy` runs:
  1. Create or refresh the app's own database role (no superuser, no bypass of row security, no create rights).
  2. Migrations, as the owner.
  3. The security check: every company table has forced row-level security, the app owns nothing and cannot
     delete business records or edit the activity log, and with no company selected nothing is visible.
  4. The storage self-test: write with an integrity check, read back, open a signed link, and confirm unsigned
     access is refused. This catches a bucket accidentally made public.
  Any failure stops the deploy and keeps the previous version running.
- **Security headers:** Content-Security-Policy (scripts only from our origin; images from our origin and the storage
  endpoint), HSTS, no framing, and no query strings in logs (they can hold one-time sign-in codes).

## Sign-in (WorkOS AuthKit)

1. The sign-in page asks our API to start (POST, so nothing secret lands in a URL). The API stores a random state
   and a PKCE verifier in a signed, 10-minute, httpOnly cookie and returns the WorkOS address.
2. The browser goes to WorkOS in the **same window**. Home-screen apps on iPhone lose the sign-in if it opens elsewhere.
3. WorkOS sends the browser back to `/api/auth/workos/callback`. The API checks the state, exchanges the code
   server-to-server (API key + PKCE) and refuses unverified emails.
4. The person is found by linked identity, or by the same verified email (then linked). Company access comes only from
   our memberships. With no company, the person goes to `/welcome`: create a company (if allowed) or ask for an invite.
5. Invites: the invite only works for the email it was sent to, checked against the verified WorkOS email.
6. Sign-out ends our session **and** the WorkOS session, so the next person on a shared phone must sign in themselves.
   Captures still waiting on the phone stay locked to their owner, as before.

Local development and the automated tests keep email-and-password sign-in (`AUTH_MODE=local`). Password sign-in
is turned off when `AUTH_MODE=workos`.

## Local rehearsal (no accounts needed)

`docker build -t buildtandem:rehearsal .` then `scripts/rehearsal.sh up`. This runs the production image against:
- a separate PostgreSQL server whose owner is not a superuser (like Render's);
- an S3-compatible server (SeaweedFS) with signature checking;
- a **simulated** WorkOS (`apps/api/test/fake-workos.ts`), which enforces client id, API key, PKCE and single-use codes.

Then:
- `scripts/rehearsal.sh e2e`: browser tests for hosted sign-in, offline capture, upload to storage and shared-phone sign-out.
- `scripts/rehearsal.sh backup` / `drill`: backups and the restore drill.
- `scripts/rehearsal.sh down`: stops it.

Behind a TLS-inspecting proxy, pass the proxy's CA as a build secret: `docker build --secret id=extra_ca,src=<ca.pem> ...`.
It is never stored in the image.

## Moving or growing later

- **Hosting:** any Docker host runs the same image. Settings are plain environment variables, and the database is
  standard PostgreSQL 16 with no provider extensions.
- **Database:** upgrade the Render plan in place, or restore a backup elsewhere ([runbook](runbooks/backup-and-restore.md)).
- **Storage:** any S3-compatible service (AWS S3, Cloudflare R2, MinIO). Copy the bucket, change five settings.
- **Sign-in:** WorkOS is three HTTPS calls in `apps/api/src/auth/workos.ts`. People are ours (`users`, `user_identities`),
  so another OpenID-style provider is a new client file, not a data migration.
- **Scale:** sessions live in the database, so more web instances can be added. Large exports and background work
  are the first things to move into a worker when needed.
