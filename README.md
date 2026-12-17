# BuildSimple (working name)

A field app for small contractors: projects, job-site photos that work with no signal, and a team with three roles.
The product name is set in one place, `packages/shared/src/brand.ts`, so renaming it is a one-line change.

**Status: milestone 2, local only.** Nothing here is deployed, and no paid service is used. All demo data is fictional.

## What works

- Sign up a company, sign in and out. Invite people by one-time link as **Owner**, **Office** or **Field**.
- Projects: create, edit, archive, restore, search.
- Photos: take or pick photos on a phone or computer. They are saved on the device first and upload when there is signal. A retry never makes a second copy.
- Photos are stored privately. They are shown only through links that expire after 15 minutes.
- Activity log: every change to projects, photos and the team, with who made it. The app cannot edit or delete it.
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
| Brightline Electric | sam@brightline.example | Owner (a separate company) |

To try it on a phone on the same Wi-Fi, run `npm run dev:web -- --host` and set `PUBLIC_ORIGIN` in `.env` to the address it prints. The camera needs HTTPS on a real phone (except on localhost), so for real phone testing use the computer's browser in phone mode, or a local HTTPS tunnel once one is approved.

Start over at any time with `npm run db:reset && npm run seed`.

## Tests

```bash
npm test          # API (against the local database) and the upload queue
npm run e2e       # browser tests: offline capture, and a lost upload reply that must not duplicate
npm run typecheck
```

The e2e tests sign up a new fictional company each run, in the local dev database.

## Layout

```
packages/shared   roles and permissions, input rules, shared types, product name
apps/api          Fastify API, SQL migrations, storage (local disk or S3-compatible), tests
apps/web          React app, installable on phones; offline queue in src/offline
e2e               Playwright browser tests
docs              architecture and decisions
```

See [docs/architecture.md](docs/architecture.md) and [docs/decisions.md](docs/decisions.md).
