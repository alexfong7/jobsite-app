# Architecture (milestone 5)

## Pieces

- **Web app** (`apps/web`): React and Vite, installable on a phone's home screen (PWA). It works offline for capture: the app shell is cached by a service worker, and photos go into an outbox in the browser's IndexedDB.
- **API** (`apps/api`): Node 22, Fastify, PostgreSQL. A single process that is easy to host on any small server later.
- **Storage**: one interface with two drivers. `local` writes files under `.data/files` and serves them through signed links. `s3` works with any S3-compatible service (Backblaze B2 for staging). The whole API test suite runs against both (`npm run test:s3` uses an S3-compatible server with signature checks); it has not yet touched B2 itself.
- **Operations tool** (`apps/api/src/ops`): database role setup, migrations, the company-isolation security check, the storage self-test, encrypted backups and the restore drill. Hosting runs it before every deploy and on a schedule. See [staging.md](staging.md).
- **Shared** (`packages/shared`): roles, default permissions and input rules. The web app and API use the same code, so the buttons people see match what the server allows.

**One set of records.** Phones and computers use the same API and the same database rows. There is no
separate mobile copy: the phone's outbox only holds captures that have not reached the server yet, and they
become ordinary records once uploaded. Edits use version numbers, so a phone and a computer cannot silently
overwrite each other.

**Contractors and subcontractors.** Each company is its own tenant, whether a general contractor or a specialty
subcontractor (set at sign-up). Wording adapts ("Client" vs "Client or general contractor"). A person can belong to
more than one company. Sharing records *between* a GC and a sub is not built; each keeps its own.

## Permissions

Owner, Office and Field are names for sets of permissions (`packages/shared/src/roles.ts`). The server checks
permissions, never role names. Each company row can store changes to a role's set (`companies.role_permissions`),
and each membership can store changes for one person (`memberships.permissions`). Both are applied on every request:
role defaults, then company changes, then the person's changes (`resolvePermissions`). Owners edit both on the Team
page. Owners can never lose team management, company settings or plan management, and those can never be granted to
Office or Field, so a company cannot lock itself out. New roles later mean a new entry, not new checks in the code.

## Sign-in, and changing provider later

Two modes, chosen by `AUTH_MODE`:
- `local` (development and tests): email and password (Argon2id).
- `workos` (staging, later production): WorkOS AuthKit hosted pages. WorkOS handles password reset, email
  verification, passkeys and MFA. Password endpoints are turned off.

Either way the result is our own server session in an httpOnly cookie, and everything else in the API depends only on
`loadAuth()` (`apps/api/src/auth/session.ts`): a user id, company id, role and permissions. Business tables point to
our own user ids. `user_identities` maps a provider's user id to ours; existing people are linked by verified email
on first managed sign-in. Company access always comes from our memberships, never from the provider. The
flow, its checks (state, PKCE, verified email, invite email match) and shared-phone sign-out are described in
[staging.md](staging.md). Moving to another provider means a new client file next to `auth/workos.ts`.

## Plans and storage

Plans, storage add-ons and feature add-ons are rows (`plans`, `storage_addons`, `feature_addons`), so prices, user
limits and allowances change without code. A company has a plan, a count of each storage add-on and a list of
feature add-ons. `apps/api/src/lib/plan.ts` computes the allowance and the bytes used (original files only, in all
projects including archived, excluding removed items, previews and thumbnails). After any change to stored files,
`checkStorageAlerts` compares use with 80/95/100% and writes a notification when a level is crossed upward; the
level drops when use drops. Nothing is blocked, charged or deleted automatically. Billing is simulated.

## Inspections

`inspections` (one row per checklist item, ordered by `position`), `inspection_results` (one row per visit, numbered
by `attempt`, with corrections as JSON), `inspection_files` (reports and photos) and `inspection_templates`
(company templates; starter templates live in code in `packages/shared/src/inspectionTemplates.ts`). Every table has
row-level security, versioning and the activity log trigger, and composite foreign keys keep everything inside one
company. Applying a template uses ids made in the browser, so a double tap cannot add a checklist twice.

## Export and location data

`GET /api/projects/:id/export` streams a zip: originals, CSV per record type (with spreadsheet formula injection
neutralised), `project.json`, `activity.csv` and a README. With location removal (the default), GPS is blanked in
JPEG EXIF and EXIF/XMP chunks are dropped from PNG and WebP; HEIC is replaced by its JPEG preview. Originals in
storage are never modified. `GET /api/photos/:id/share-copy` gives one picture without location.

## Files

| What | Kept | Shown |
|---|---|---|
| Photos | Original file, byte for byte (JPEG, PNG, WebP, HEIC; up to 25 MB) | Preview (2400 px JPEG) and thumbnail (480 px), made on the phone |
| Receipts | Original picture | Preview and thumbnail |
| Invoice and document files | PDF or image as uploaded (up to 50 MB for documents) | Opened through a signed link |

Files are stored under content-addressed keys and served only through signed links that expire. The storage
interface has a local-disk driver (used now) and an S3-compatible driver, so files can move to any compatible
provider. Storage optimisation (e.g. moving old originals to cheaper storage) can be evaluated later without
changing the app.

## The device outbox and shared phones

Captures waiting to upload are encrypted on the device. At sign-in the server gives the phone a key for that person
and company (derived from a server secret, `DEVICE_KEY_SECRET`). The phone stores it as a non-extractable browser
key and seals each capture with AES-GCM. On sign-out the key is deleted; when someone else signs in, other people's
keys are deleted. So the next person on a shared phone cannot open, see or upload another person's captures; they
wait, sealed, until their owner signs in again. The upload badge shows **Pending**, **Failed** (with Retry) and
**Uploaded** (the last 7 days).

Keys are versioned (`DEVICE_KEY_ID`, `DEVICE_KEY_PREVIOUS`). Each capture records the key id that sealed it, and the
phone re-seals waiting captures with the current key at sign-in. See `docs/runbooks/device-key-rotation.md`.

## Data safety

| Risk | What stops it |
|---|---|
| One company sees another's data | PostgreSQL row-level security on every business table, forced even for the table owner. The app connects as a role that cannot bypass it. The current company is set inside each transaction. Tests check this directly in the database, not only through the API. |
| Records deleted by mistake or by a bug | The app's database role has no DELETE permission on any business table or the activity log. Photos, receipts, invoices, schedule items and documents are soft-deleted and can be restored. |
| Activity log changed after the fact | Written by database triggers, not by app code. The app role can only add and read rows. |
| Duplicate photos from retries | Each photo gets its id on the phone. Uploading the same id with the same bytes returns the existing photo. The same id with different bytes is refused (409). |
| Photo corrupted on the way | The phone sends a SHA-256 of the exact bytes. The server recomputes it and refuses a mismatch (422), and the phone retries. |
| Wrong file type uploaded | The server checks the file's first bytes (JPEG, PNG, WebP, HEIC, PDF as allowed per kind), whatever the file name says. |
| A record linked to another company's project | Composite foreign keys tie every receipt, invoice, schedule item and document to a project of the same company. |
| The same supplier invoice entered twice | A unique index on company + vendor + invoice number (ignoring void and removed ones). |
| Two people editing at once | Projects, receipts, invoices and schedule items have version numbers. A save based on an old version is refused, with a message to reload. |
| Stolen session or forged request | Session cookie is httpOnly and SameSite=Lax. Only a hash of the token is stored. Changes need a custom header, and the Origin is checked. Sign-in is rate-limited. Passwords use Argon2id. |
| Photo links shared outside the company | Links are signed and expire after 15 minutes. The files are never public; the pre-deploy storage self-test fails if the bucket allows unsigned access. |
| A change that weakens company isolation | The pre-deploy security check blocks the deploy: every company table must have forced row-level security, the app role must not own tables, bypass row security, delete records or edit the activity log. |
| Database lost or corrupted | Provider backups with point-in-time recovery, plus our own encrypted daily backup in a separate bucket under Object Lock, proved weekly by an automatic restore drill ([runbook](runbooks/backup-and-restore.md)). |
| Removed team member keeps access | Membership is checked on every request. Removing someone also ends their sessions. |

## The upload queue (`apps/web/src/offline/sync.ts`)

1. On save, the phone keeps the original, makes a preview (longest side 2400 px) and a thumbnail, fingerprints the original, seals all of it with the person's device key and stores it in the outbox. Nothing waits for the network.
2. The queue sends one capture (photo or receipt) at a time, oldest first, whenever it is online: at start, after each capture, when signal returns, and when the app comes back to the foreground.
3. Server answers are sorted into done, retry later (no signal, 5xx, 422, 429: back-off from 2 s up to 5 min), paused (signed out) and needs a person (the badge shows these, with Retry and Discard).
4. If the app is closed mid-upload, that photo is simply queued again next time. The server makes the repeat harmless.

**Limit:** iPhone web apps cannot upload in the background. Captures upload while the app is open. A native wrapper would be needed for background upload; see docs/device-testing.md for how to measure it and the options.

## Simulated or not yet real

- **Email:** invite links are shown on screen to copy and send. Storage alert emails are only logged (`[simulated email]`). No email service is approved.
- **Billing:** plan and storage changes are recorded but nothing is charged; the app labels this "Simulated".
- **Storage:** local disk in development. S3 driver tested against an S3-compatible server, not yet against B2 itself (first staging deploy does that, via the storage self-test).
- **Demo photos, receipts and PDFs:** generated, labelled fictional in the seed script and on the PDFs.
- **Receipt reading (text extraction):** not built. There is an adapter (`apps/api/src/receipts/reader.ts`) with only a "none" setting; a paid provider can be plugged in later as an add-on.
- **Real-device testing:** not done; checklist in docs/device-testing.md.
- **Hosting:** staging is defined (`render.yaml`) and rehearsed locally with a **simulated** WorkOS; not deployed until the founder applies it. See [staging.md](staging.md) and [founder-checklist.md](founder-checklist.md).
