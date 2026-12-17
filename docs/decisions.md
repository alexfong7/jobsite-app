# Decisions

## Made (approved by the founder)

| # | Decision | Where it shows |
|---|---|---|
| 1 | Architecture: web app (PWA) + one API + PostgreSQL + object storage | whole repo |
| 2 | Core stack: TypeScript, React, Node, PostgreSQL | whole repo |
| 4 | Receipt reading as a paid add-on behind an adapter | not built yet (later milestone) |
| 5 | Roles in v1: Owner, Office, Field | `packages/shared/src/roles.ts` |
| 7 | Code lives in its own private repo | this repo |
| 9 | Data retention (soft delete, 30-day restore, permanent activity log) | `apps/api/migrations/001_init.sql` |
| 11 | Pilot users | after milestone review |

## Made during milestone 2 (please confirm)

- **Own sign-in instead of a sign-in vendor.** Email and password, Argon2id, server sessions. It keeps cost at zero and avoids a vendor trial. A vendor (with Google/Apple sign-in, password reset by email) can be added later.
- **No password reset yet.** It needs an email service. Until then an Owner can remove and re-invite a person.
- **Field role cannot see archived projects**, and can edit or remove only their own photos.
- **Photos are resized on the phone** to 2400 px on the long side. This is plenty for site records and saves data on job sites. Originals are not kept.
- **Invites expire in 7 days** and work once. Inviting the same email again cancels the earlier link.

## Waiting on the founder

| # | Decision | Why it matters |
|---|---|---|
| 3 | Vendor trials (hosting, storage, email) | Needed before anyone outside can use it. Nothing has been signed up for. |
| 6 | Pricing model | Shapes company limits and the receipt add-on. |
| 8 | Product name and domain | The name is in one setting (`brand.ts`). |
| 10 | Notebook format | Separate from the app. |
| — | Sign-in vendor vs our own (above) | Our own works today; a vendor adds password reset and Google/Apple sign-in. |

## Known limits

- iPhone uploads happen only while the app is open (no background upload in web apps).
- Photos waiting on a shared phone stay on that phone after sign-out, and upload when the same person signs in again. Nobody else's account sends them.
- No email: invite links are copied by hand.
- Not deployed. The S3 storage driver has not been tested against a real service.
