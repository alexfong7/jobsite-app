# Founder checklist: staging environment (milestone 5)

Everything you do here happens in a web browser, in each provider's dashboard. Nothing needs a terminal.
Do the parts in order. Each step says where to click and what to copy where.

**Ground rules**
- Secrets (keys, passwords) go **only** into the provider dashboards and your password manager. Never paste them into chat, email or GitHub.
- Use test data only on staging. Staging shows a yellow "Staging · test data only" label on every screen and is hidden from search engines.
- Steps marked **💲 costs money** need your approval first. Nothing in this repository can start a paid service by itself.

## Part 0 — Approve the cost (decide first)

| Item | Plan | Estimated cost |
|---|---|---|
| Render web service | Starter | ~$7/month |
| Render Postgres 16 | basic-256mb, 1 GB disk, daily backups + point-in-time recovery | ~$6–7/month |
| Render cron jobs (daily backup, weekly restore drill) | Starter, billed per minute | ~$1/month each (minimum charge) |
| Backblaze B2 | Pay as you go | $0 at staging size (first 10 GB free) |
| WorkOS AuthKit | Staging environment | $0 |
| **Total** | | **about $15–17/month** while staging exists |

Prices come from public pricing pages. Confirm them on Render's approval screen in Part 3, step 4. You can stop all
charges at any time by deleting the Render project. Render's free database tier was rejected because it has no
backups (see decisions.md).

☐ I approve the staging cost above (or tell me which part to change).

## Part 1 — WorkOS (dashboard.workos.com): sign-in

Use the **Staging** environment (the switch at the top left of the dashboard). Production comes later, with separate approval.

1. ☐ **Authentication → Methods**: turn on **Email + Password**. Passkeys are optional (they work well on phones). Leave the social logins off for now.
2. ☐ Check that **email verification** is required (the default). BuildTandem also refuses unverified emails itself.
3. ☐ **API Keys**: copy the **Client ID** (starts with `client_`) and the **API key** (starts with `sk_test_`) into your password manager. You will paste both into Render in Part 3.
4. ☐ **Redirects**: come back here after Part 3, once you have the staging address:
   - **Redirect URI**: `https://<staging address>/api/auth/workos/callback`
   - **Sign-out redirect**: `https://<staging address>/login`
   - **App homepage URL** and **Sign-in endpoint**: `https://<staging address>/login`

## Part 2 — Backblaze B2 (secure.backblaze.com): private file storage

Bucket names are global, so add something unique, e.g. `buildtandem-stg-files-7q2k`.

1. ☐ **Buckets → Create a Bucket**: the **files** bucket.
   - Files in Bucket: **Private**
   - Default Encryption: **Enable** (SSE-B2)
   - Object Lock: **Disable** (deleting old file versions is handled by the lifecycle rule below)
2. ☐ On the files bucket, **Lifecycle Settings**: choose **Keep prior versions for this number of days: 30**. A file that is overwritten or deleted by mistake stays recoverable for 30 days.
3. ☐ **Create a Bucket**: the **backups** bucket.
   - Files in Bucket: **Private**
   - Default Encryption: **Enable**
   - Object Lock: **Enable**. Then set the default retention: mode **Governance**, **30 days**.
     During that time a backup cannot be deleted, even with a leaked key.
4. ☐ On the backups bucket, **Lifecycle Settings → Use custom lifecycle rules**: add file path `db/`, "Days till hide" **35**, "Days till delete" **1**. This keeps about five weeks of daily backups.
5. ☐ Write down the **Endpoint** shown on the bucket card, e.g. `s3.us-west-004.backblazeb2.com`. The part after `s3.` and before `.backblazeb2.com` is the region, e.g. `us-west-004`.
6. ☐ **Application Keys → Add a New Application Key**, twice:
   - `bt-staging-files`: access **only** the files bucket, **Read and Write**.
   - `bt-staging-backups`: access **only** the backups bucket, **Read and Write**.
   Each shows a **keyID** and **applicationKey** once. Copy both into your password manager straight away.

No CORS setting is needed: the app only shows images through short-lived signed links.

## Part 3 — Render (dashboard.render.com): hosting and database

1. ☐ **Account settings → GitHub**: connect GitHub, and allow Render access to **only** the `jobsite-app` repository.
2. ☐ **Environment Groups → New Environment Group**, named exactly `buildtandem-staging-secrets`, with:

   | Key | Value |
   |---|---|
   | `WORKOS_CLIENT_ID` | Client ID from Part 1 |
   | `WORKOS_API_KEY` | API key from Part 1 |
   | `ALLOWED_EMAILS` | Who may create a company on staging, comma-separated. A whole domain works too, e.g. `@yourbusiness.com, tester@example.com` |
   | `S3_ENDPOINT` | `https://` + the endpoint from Part 2, step 5 |
   | `S3_REGION` | region from Part 2, step 5 (e.g. `us-west-004`) |
   | `S3_BUCKET` | files bucket name |
   | `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | `bt-staging-files` keyID / applicationKey |
   | `BACKUP_S3_BUCKET` | backups bucket name |
   | `BACKUP_S3_ACCESS_KEY_ID` / `BACKUP_S3_SECRET_ACCESS_KEY` | `bt-staging-backups` keyID / applicationKey |

   This group is created by hand because Render Blueprints cannot ask for secret values inside a group.
3. ☐ **New → Blueprint**: pick the `jobsite-app` repository, branch `main`. Render reads `render.yaml` and lists
   what it will create: project **buildtandem**, environment **staging**, a web service, a Postgres database,
   two cron jobs and the group `buildtandem-staging-settings`.
4. ☐ **💲 costs money.** Check the plans and prices on that screen against Part 0, then **Apply**.
   The first deploy takes about 5–10 minutes. Before going live it runs these checks, and stops the deploy if any fails:
   - database role setup
   - migrations
   - the company-isolation security check
   - the storage self-test
5. ☐ Open **buildtandem-staging → Logs**. You should see `PASS` lines and then `storage self-test passed (s3)`.
   If a step fails, the deploy stops and the message says why. Send me that message (it contains no secrets).
6. ☐ Copy the service address (e.g. `https://buildtandem-staging.onrender.com`). Open `<address>/api/health`.
   It should show `"ok":true,"env":"staging"`. Then finish **Part 1, step 4**.
7. ☐ **Environment Groups → buildtandem-staging-settings**: copy each generated value into your password
   manager: `APP_DB_PASSWORD`, `SESSION_SECRET`, `FILE_SIGNING_SECRET`, `DEVICE_KEY_SECRET` and `BACKUP_ENCRYPTION_KEY`.
   - **Losing `BACKUP_ENCRYPTION_KEY` makes every backup unreadable.**
   - Changing `DEVICE_KEY_SECRET` without the runbook strands photos waiting on phones.
8. ☐ **Workspace settings → Notifications**: send failed deploys and failed cron jobs to your email.

## Part 4 — First use and real-device tests

1. ☐ On a computer, open the staging address → **Create your company account** with an email on `ALLOWED_EMAILS`.
   Verify the email, then name the company (fictional name and data, please).
2. ☐ **Team → Invite** someone (yourself on another address works) as **Field**. Open the link on a phone. It only works for the invited email.
3. ☐ Run the **staging** section of [device-testing.md](device-testing.md) on at least one iPhone and one Android phone, installed to the home screen. Steps S1–S6 there (sign-in from the home-screen app, offline capture, shared-phone sign-out) are the ones I cannot test without real phones.
4. ☐ Backups: **buildtandem-staging-backup → Trigger Run**. The log should end with `backup written: db/...`.
5. ☐ Restore drill: **buildtandem-staging-restore-drill → Trigger Run**. The log should end with `restore drill passed`.
   If it says it could not create the scratch database, tell me. It means Render's database user lacks that right, and I will switch the drill to a separate database.
6. ☐ Send me: the staging address, the device-test table, and any log lines that say `FAIL`.

## Part 5 — Later (not now)

- **Postmark** (email): once the business email domain is set up. Until then invite links are copied by hand, and storage alert emails are simulated.
- **Production**: a separate environment, separate WorkOS production keys, a second B2 region for a copy of the files, and a paid domain. Each needs your approval.
- **Custom domain** for staging: optional. The `onrender.com` address is fine for testing.

## Stopping or pausing staging

- **Pause compute:** suspend the web service and both cron jobs (each service → **Settings → Suspend**). The database still bills while it exists.
- **Stop all Render charges:** delete the Render project **buildtandem**.
  - Download a backup first if you want to keep the test data: B2 → backups bucket → `db/...`.
  - Backups are encrypted; keep `BACKUP_ENCRYPTION_KEY` with them.
- **B2 and WorkOS** cost nothing at this size and can stay.
