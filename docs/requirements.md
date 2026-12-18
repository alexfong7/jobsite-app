# BuildTandem: master product requirements

Working product name: **BuildTandem** (set in `packages/shared/src/brand.ts`; the name and brand colours can
change without code changes elsewhere). This document collects every decision the founder has approved so far.
It is the reference for what the product must do. Section numbers are stable, so they can be cited in reviews.

Status markers: **Built** (in the local app, tested), **Partly built**, **Planned** (approved, not built yet),
**Simulated** (works locally, but no real external service is connected).

## 1. Who it is for

Small general contractors, builders and specialty subcontractors (roughly 1–15 people). Field crews use phones on
job sites with poor signal. The office uses a computer. Both use the same records. **Built.**

Out of scope at this stage (approved): Gantt charts, invoice generation, payment processing, full accounting.

## 2. Plans and pricing

| | Solo | Team |
|---|---|---|
| Price | $35 / month | $60 / month |
| Users | 1 | up to 5 |
| Storage | 50 GB | 100 GB shared |

Extra storage: +50 GB $3/month, +100 GB $5/month, +250 GB $10/month (can be combined).

- 2.1 Prices, user limits and allowances are configuration (database rows), not code. **Built** (`plans`, `storage_addons` tables).
- 2.2 Core functionality is in both plans, including the inspection tracker. **Built** (no feature is plan-gated).
- 2.3 Optional add-ons: AI receipt reading, premium document templates. Listed in `feature_addons`, marked not available. **Planned.**
- 2.4 User limit enforced when inviting (people plus pending invites) and again when an invite is accepted. **Built.**
- 2.5 Changing plan or storage: only owners. A smaller plan is refused while the team is larger than its limit. **Built; billing Simulated.**
- 2.6 No billing provider is connected. No payment is taken. **Simulated.**

## 3. Storage

- 3.1 Storage use dashboard: total, by kind of file and by project, with export per project. **Built** (Plan & storage page).
- 3.2 Counts the original files customers uploaded: photos, receipts, invoice files, documents, inspection photos and reports. **Built.**
- 3.3 Archived projects keep counting until their files are removed. **Built.**
- 3.4 Thumbnails, previews and backups are never counted or billed. Removed items waiting out their 30-day restore period are not counted. **Built.**
- 3.5 Notifications at 80% and 95% (and at 100%), shown in the app to people with storage access. A drop below a level resets it, so a later rise alerts again. **Built.** Email copies: **Simulated** (logged only; no email service approved).
- 3.6 No automatic overage charges and no automatic file deletion, ever. At 100% uploads still work so nothing from the field is lost. **Built.** (Whether uploads should eventually be paused when full is an open question, see decisions.)
- 3.7 Complete project export: one zip with every original file and every record (CSV and JSON) plus the activity log, readable without the app. Archived projects can be exported. Exports are recorded in the activity log. **Built.**
- 3.8 Originals are preserved byte for byte; the app shows optimized previews and thumbnails. **Built.**

## 4. Inspection tracker (both plans)

- 4.1 Inspection checklist per project. **Built.**
- 4.2 Editable starting templates: residential new build, ADU, kitchen/bath remodel, and trades (electrical, plumbing, HVAC/mechanical, concrete, framing, roofing), plus internal quality control. They are general and say so; required inspections vary by jurisdiction. **Built.**
- 4.3 Add, rename, remove (with restore), reorder and customize inspections; types: required, special inspection, internal QC; mark "not needed". **Built.**
- 4.4 Track scheduled date and time window, responsible person, inspector name, agency and contact, permit or request number, results per visit, corrections (with check-off) and reinspections (visit numbers). **Built.**
- 4.5 Attach inspection reports (PDF or image) and photos. **Built** (online only; not in the offline queue yet).
- 4.6 Scheduled inspections appear in the calendar, weekly lookahead (including print) and the Home "Next 7 days". **Built.**
- 4.7 Companies save customized checklists as reusable company templates (from scratch, from a starter, or from a project). **Built.**
- 4.8 Default permissions: Office and Owner manage checklists and templates; Field can view and record results and attachments. Adjustable per company and per person (section 5). **Built.**

## 5. Permissions and workflow

- 5.1 Roles Owner, Office, Field are sets of permissions. Owners can change what each role can do for their company, and adjust individual people. **Built** (Team page → Permissions).
- 5.2 Owners always keep team management, company settings and plan management. These can never be given to Office or Field. **Built.**
- 5.3 Default rules confirmed as defaults:
  - Receipts: Field adds receipts and sees only their own; can edit their own until reviewed. Office and Owner review, edit and reopen. **Built.**
  - Invoices: Office and Owner only. Received → Approved → Paid, plus Disputed and Void. Duplicate vendor + invoice number refused. **Built.**
  - Schedule: everyone can view; Office and Owner edit. **Built.**
- 5.4 Authorized people (invoice permission) can set and correct the payment date of a paid invoice; not in the future, and a paid invoice always has one. **Built.**
- 5.5 GPS and other location metadata stay in the private originals. When exporting or sharing outside the company, location is removed by default (with an option to keep it on exports). Single photos have "Copy to share (no location)". **Built.** HEIC pictures are replaced by their JPEG preview when location is removed (HEIC cannot be edited safely in place).

## 6. Records, data safety and isolation

- 6.1 Phones and computers use the same authoritative records; offline captures become ordinary records once uploaded. **Built.**
- 6.2 Company data isolation enforced by the database (row-level security), tested directly. **Built**, including all milestone 4 tables.
- 6.3 Soft delete with 30-day restore; permanent activity log the app cannot change. **Built.**
- 6.4 Captures waiting on a phone are encrypted per person. Device key rotation and recovery procedure established and tested before pilots (`docs/runbooks/device-key-rotation.md`). **Built and tested (automated)**; real-device rehearsal **Planned**.

## 7. Infrastructure and security

- 7.1 Managed authentication, hosting, storage and email: researched with estimated costs (`docs/providers.md`). **No accounts created; awaiting approval.**
- 7.2 Keep providers replaceable: S3-compatible storage interface, provider-neutral user ids, standard PostgreSQL, plain SMTP/HTTP email adapter. **Built** (storage, auth design); email adapter **Planned**.
- 7.3 BuildTandem is completely separate from the founder's other businesses: its own repository, no shared accounts, code, data, branding or infrastructure.
- 7.4 Do not sacrifice security or data integrity to reduce costs.

## 8. Development controls

- 8.1 Fictional data. No paid services, no public deployment without approval. Staging (test data only) is prepared but waits on the founder's approval.
- 8.2 Brand colours configurable while marketing concepts are evaluated (`brand.ts`; injected at build, icons regenerated by `npm run icons`). **Built.**
- 8.3 Automated tests (API, offline queue, browser) and mobile and desktop visual review each milestone.
- 8.4 Documentation updated and work pushed to GitHub each milestone; stop for review at the end of each milestone.
- 8.5 Simulated functionality is labelled as such in the app and in the docs.

## 9. Earlier approved scope (milestones 1–3, unchanged)

Projects (create, edit, archive, restore); photos with offline capture and originals kept; receipts (capture,
review, print); incoming invoice tracking; month schedule and 1–3 week lookahead; project documents; invites by
link (7 days, single use, revocable); real-device testing before pilots; minimal vendor lock-in; general
contractors and subcontractors as separate companies.

## 10. Milestone 5: managed infrastructure and staging

- 10.1 Managed sign-in through WorkOS AuthKit: verified email required, invites bound to the invited email, sign-out ends the provider session (shared phones), staging limited to allowed emails. **Built; tested against a simulated WorkOS.** Real WorkOS: after the founder checklist.
- 10.2 Local email-and-password sign-in kept for development and tests. **Built.**
- 10.3 Hosting on Render: one Docker image, manual deploys, each gated by database role setup, migrations, the company-isolation check and the storage self-test. **Built; rehearsed locally**, not deployed.
- 10.4 PostgreSQL 16 on Render with provider backups and point-in-time recovery; no public database access. **Defined** (`render.yaml`).
- 10.5 Private file storage on Backblaze B2 through the S3 driver: private buckets, encryption at rest, integrity checks on upload, signed links that expire. **Built; full test suite passes against an S3-compatible server.** Real B2: first staging deploy.
- 10.6 Our own encrypted daily backups to a separate bucket under Object Lock, a weekly automatic restore drill, and a restore tool that never overwrites a database. **Built and tested.**
- 10.7 Company isolation re-checked automatically before every deploy and after every restore. **Built.**
- 10.8 Offline capture, the shared-phone lock and upload checked against the production build (installed app opened with no signal). **Built; browser-tested.** Real phones: founder checklist Part 4.
- 10.9 Everything the founder does is in web dashboards, in one checklist ([founder-checklist.md](founder-checklist.md)). **Done.**
- 10.10 Infrastructure replaceable: standard PostgreSQL, S3 API, plain environment variables, provider-neutral identities. **Built.**
- 10.11 Email (Postmark): **Planned**, pending business email. Still simulated.
