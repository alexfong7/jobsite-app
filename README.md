# BuildTandem (working name)

A field and office app for small general contractors and specialty subcontractors: projects, job-site photos and receipts that work with no signal, incoming invoices, a monthly schedule with a weekly lookahead, project documents and an inspection tracker.
The product name and brand colours are set in one place, `packages/shared/src/brand.ts` (run `npm run icons` after changing colours). BuildTandem is a standalone business: it shares no accounts, code, data or infrastructure with any other company.

**Status: milestone 4, local only.** Nothing here is deployed, and no paid service is used. All demo data is fictional. Billing and email are simulated.

Product requirements: [docs/requirements.md](docs/requirements.md).

## What works

- Sign up a company, sign in and out. Invite people by one-time link as **Owner**, **Office** or **Field**.
- Projects: create, edit, archive, restore, search.
- Photos: take or pick photos on a phone or computer. They are saved on the device first and upload when there is signal. A retry never makes a second copy.
- Photos are stored privately. They are shown only through links that expire after 15 minutes.
- Photos keep the original file untouched (including iPhone HEIC). The app shows a compressed preview and thumbnail.
- **Receipts:** capture on the phone (works offline), review and edit in the office, filter by project, month and status, print or save as PDF with category totals and pictures. Field staff see only their own.
- **Incoming invoices:** track bills from suppliers and subcontractors: due dates, overdue, approved, paid, with the PDF attached. Duplicate invoice numbers per vendor are refused. Tracking only: no payments, no invoice creation, no accounting.
- **Schedule:** month view and a 1–3 week lookahead, filter by project or "assigned to me", printable lookahead. Field can view; Office and Owner can edit.
- **Documents:** plans, permits, contracts and specs per project (PDF or image).
- **Inspection tracker:** a checklist per project from editable starting templates (residential, ADU, remodel, trades, internal QC). Dates, responsible person, inspector, results per visit, corrections, reinspections, report and photo attachments. Scheduled inspections show in the calendar, lookahead and Home. Companies save their own templates.
- **Plans and storage:** Solo ($35, 1 user, 50 GB) and Team ($60, 5 users, 100 GB) plus extra storage, all from database rows. User limits enforced. Storage dashboard by kind and project; in-app alerts at 80%, 95% and 100%; no automatic charges or deletion. *Billing is simulated: nothing is charged.*
- **Project export:** one zip with every original and every record (CSV, JSON) and the activity log. Photo location is removed by default. Single photos can be copied for sharing without location.
- **Permissions:** Owners change what each role can do, and adjust individual people (Team → Permissions). Owner-only powers cannot be given away.
- **Invoices:** authorised people can correct the payment date.
- Captures waiting to upload are encrypted on the device per person. Someone else signing in on the same phone cannot see or send them. Status is shown as Pending, Failed or Uploaded. The key can be rotated safely ([runbook](docs/runbooks/device-key-rotation.md)).
- Activity log: every change, with who made it. The app cannot edit or delete it.
- Companies never see each other's data. The database enforces this, not just the app.

## Run it on your computer

You need Node 22 and PostgreSQL 16 installed (the script uses the `initdb` and `pg_ctl` programs).

```bash
npm install
npm run db:start      # local Postgres on port 54329, data in .data/pg
cp .env.example .env  # optional: the defaults already work for local use
npm run seed          # fictional demo companies, projects and photos
npm run dev:api       # API on http://127.0.0.1:8787
npm run dev:web       # app on http://localhost:5173
```

Demo sign-ins (password `demo-password-123` for every account):

| Company | Person | Role |
|---|---|---|
| Ridgeline Builders | jordan@ridgeline.example | Owner |
| Ridgeline Builders | kim@ridgeline.example | Office |
| Ridgeline Builders | mateo@ridgeline.example | Field |
| Brightline Electric | sam@brightline.example | Owner (a separate subcontractor company, Solo plan) |

To try it on real phones on the same Wi-Fi, run `npm run dev:device` (local self-signed HTTPS) and follow [docs/device-testing.md](docs/device-testing.md).

Start over at any time with `npm run db:reset && npm run seed`.

## Tests

```bash
npm test          # API (against the local database) and the upload queue
npm run e2e       # browser tests: offline photo and receipt capture, lost upload reply, shared phone, inspections
npm run typecheck
```

The e2e tests sign up a new fictional company each run, in the local dev database.

## Layout

```
packages/shared   roles and permissions, input rules, shared types, product name
apps/api          Fastify API, SQL migrations, storage (local disk or S3-compatible), tests
apps/web          React app, installable on phones; offline queue in src/offline
e2e               Playwright browser tests
docs              requirements, architecture, decisions, providers, device testing, runbooks
scripts           local database, phone testing, icon drawing
```

See [docs/requirements.md](docs/requirements.md), [docs/architecture.md](docs/architecture.md), [docs/decisions.md](docs/decisions.md), [docs/providers.md](docs/providers.md), [docs/device-testing.md](docs/device-testing.md) and [docs/runbooks/device-key-rotation.md](docs/runbooks/device-key-rotation.md).
