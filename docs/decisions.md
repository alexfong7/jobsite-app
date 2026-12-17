# Decisions

## Made (approved by the founder)

| # | Decision | Where it shows |
|---|---|---|
| 1 | Architecture: web app (PWA) + one API + PostgreSQL + object storage | whole repo |
| 2 | Core stack: TypeScript, React, Node, PostgreSQL | whole repo |
| 4 | Receipt reading as a paid add-on behind an adapter | `apps/api/src/receipts/reader.ts` (adapter only, set to none) |
| 5 | Roles in v1: Owner, Office, Field, expandable later | `packages/shared/src/roles.ts`, `companies.role_permissions` |
| 7 | Code lives in its own private repo | this repo |
| 9 | Data retention (soft delete, 30-day restore, permanent activity log) | `apps/api/migrations/001_init.sql` |
| 11 | Pilot users | after milestone review |

## Approved at milestone 2 review

- Keep our own sign-in for local development; evaluate a managed provider before pilots; keep provider migration possible (see architecture).
- Keep originals; generate previews (done in milestone 3).
- Field cannot see archived projects by default (now a permission an Owner can grant).
- Invites: 7 days, single use, revocable (Team page → Cancel).
- Waiting captures locked per person on shared devices; Pending / Failed / Uploaded statuses (done in milestone 3).

## Made during milestone 3 (please confirm)

- **Receipts:** Field sees only their own and can edit one until the office reviews it. Office and Owner review, edit and reopen. Totals are optional at capture (the office can fill them in).
- **Invoices:** statuses Received → Approved → Paid, plus Disputed and Void. Marking paid records today's date. Duplicate vendor + invoice number is refused. Field cannot see invoices.
- **Schedule:** Field can view all of the company's schedule but not change it. Items span dates; no dependencies, no Gantt.
- **Documents:** Field can view and download; Office and Owner add and remove.
- **Device key secret:** one server secret derives each person's outbox key. Changing it makes waiting captures on phones unreadable, so it must be rotated with care (keep the old one until phones have uploaded).

## Made during milestone 2 (earlier record)

- **Own sign-in instead of a sign-in vendor.** Email and password, Argon2id, server sessions. It keeps cost at zero and avoids a vendor trial. A vendor (with Google/Apple sign-in, password reset by email) can be added later.
- **No password reset yet.** It needs an email service. Until then an Owner can remove and re-invite a person.
- **Field role cannot see archived projects**, and can edit or remove only their own photos.
- ~~Photos resized, originals not kept~~: changed in milestone 3; originals are kept.
- **Invites expire in 7 days** and work once. Inviting the same email again cancels the earlier link.

## Waiting on the founder

| # | Decision | Why it matters |
|---|---|---|
| 3 | Vendor trials (hosting, storage, email) | Needed before anyone outside can use it. Nothing has been signed up for. |
| 6 | Pricing model | Shapes company limits and the receipt add-on. |
| 8 | Product name and domain | The name is in one setting (`brand.ts`). |
| 10 | Notebook format | Separate from the app. |
| — | Managed sign-in provider (evaluate before pilots) | Adds password reset by email and Google/Apple sign-in. Needs a vendor trial. |
| — | Permission editing screen | API exists; decide which permissions Owners may change. |
| — | Location data in originals | Originals keep the camera's EXIF data, which can include GPS. Keep, or strip on upload? |
| — | Real-device test sign-off | Run docs/device-testing.md on at least one iPhone and one Android phone. |

## Known limits

- iPhone uploads happen only while the app is open (no background upload in web apps). See docs/device-testing.md.
- Captures waiting on a shared phone stay on that phone, encrypted, after sign-out, and upload when the same person signs in again. Nobody else can open or send them. If that person never signs in again on that phone, the captures never upload.
- No email: invite links are copied by hand.
- Not deployed. The S3 storage driver has not been tested against a real service.
- No password reset (needs email). An Owner can remove and re-invite someone.
- Receipts have no automatic text reading. Invoices are tracking only: no payments, no accounting export.
- GC and subcontractor companies cannot share records with each other yet.
