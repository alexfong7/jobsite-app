# Architecture (milestone 2)

## Pieces

- **Web app** (`apps/web`): React and Vite, installable on a phone's home screen (PWA). It works offline for capture: the app shell is cached by a service worker, and photos go into an outbox in the browser's IndexedDB.
- **API** (`apps/api`): Node 22, Fastify, PostgreSQL. A single process that is easy to host on any small server later.
- **Storage**: one interface with two drivers. `local` writes files under `.data/files` and serves them through signed links. `s3` works with any S3-compatible service. The S3 driver is written but has **not** been run against a real bucket, because no vendor was approved.
- **Shared** (`packages/shared`): roles, permission checks and input rules. The web app and API use the same code, so the buttons people see match what the server allows.

## Data safety

| Risk | What stops it |
|---|---|
| One company sees another's data | PostgreSQL row-level security on every business table, forced even for the table owner. The app connects as a role that cannot bypass it. The current company is set inside each transaction. Tests check this directly in the database, not only through the API. |
| Records deleted by mistake or by a bug | The app's database role has no DELETE permission on projects, photos or the activity log. Photos are soft-deleted and can be restored for 30 days. |
| Activity log changed after the fact | Written by database triggers, not by app code. The app role can only add and read rows. |
| Duplicate photos from retries | Each photo gets its id on the phone. Uploading the same id with the same bytes returns the existing photo. The same id with different bytes is refused (409). |
| Photo corrupted on the way | The phone sends a SHA-256 of the exact bytes. The server recomputes it and refuses a mismatch (422), and the phone retries. |
| Wrong file type uploaded | The server checks the file's first bytes (JPEG, PNG or WebP only), whatever the file name says. |
| Two people editing a project at once | Each project has a version number. A save based on an old version is refused, with a message to reload. |
| Stolen session or forged request | Session cookie is httpOnly and SameSite=Lax. Only a hash of the token is stored. Changes need a custom header, and the Origin is checked. Sign-in is rate-limited. Passwords use Argon2id. |
| Photo links shared outside the company | Links are signed and expire after 15 minutes. The files are never public. |
| Removed team member keeps access | Membership is checked on every request. Removing someone also ends their sessions. |

## The upload queue (`apps/web/src/offline/sync.ts`)

1. On save, the phone shrinks the photo (longest side 2400 px, so a 4 MB camera file is about 0.5 MB), makes a thumbnail, fingerprints it, and stores everything in the outbox. Nothing waits for the network.
2. The queue sends one photo at a time, oldest first, whenever it is online: at start, after each capture, when signal returns, and when the app comes back to the foreground.
3. Server answers are sorted into done, retry later (no signal, 5xx, 422, 429: back-off from 2 s up to 5 min), paused (signed out) and needs a person (the badge shows these, with Retry and Discard).
4. If the app is closed mid-upload, that photo is simply queued again next time. The server makes the repeat harmless.

**Limit:** iPhone web apps cannot upload in the background. Photos upload while the app is open. A native wrapper would be needed for background upload; that is a later decision.

## Simulated or not yet real

- **Email:** invite links are shown on screen to copy and send. No email is sent, because no email service is approved.
- **Storage:** local disk. The S3 driver is untested against a real service.
- **Demo photos:** generated pictures, labelled fictional in the seed script.
- **Hosting:** none. Everything runs on your computer.
