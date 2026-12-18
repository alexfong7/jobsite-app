# Managed providers: recommendations and estimated costs

**Status (milestone 5): WorkOS, Render and Backblaze B2 accounts created by the founder; Postmark pending. Nothing is
deployed and nothing paid is active; staging waits on [founder-checklist.md](founder-checklist.md).** Prices below come from
public pricing pages and third-party comparisons found in December 2026. Several sources disagreed with each
other, so every figure must be checked on the provider's own pricing page before approval. Taxes and currency
are excluded. Estimates are monthly.

## Assumptions for the estimates

| | Pilot | Growth |
|---|---|---|
| Companies | 10 | 500 |
| People signing in | 30 | 1,500 |
| Stored originals | 300 GB | 25 TB |
| Transactional emails (invites, password resets, storage alerts) | < 1,000 | ~ 20,000 |

## Recommendations

| Need | Recommended | Alternative | Why |
|---|---|---|---|
| Sign-in | **WorkOS AuthKit** | Clerk | Free up to 1 million monthly active users, enterprise SSO available later per connection. Clerk is also free at our scale (50,000 retained users) and has polished UI, with paid add-ons for some features. |
| Hosting (API + web) and database | **Render** (web service + Render Postgres with point-in-time recovery) | Fly.io (Managed Postgres) | Predictable, managed Postgres with backups and point-in-time recovery; plain Node and Docker, so it can move. Fly.io is cheaper at small scale but its older Postgres option is unmanaged; only its newer Managed Postgres is comparable. |
| File storage | **Backblaze B2** (primary) + a copy in a second provider | Cloudflare R2 | B2 is about $6.95/TB a month with free download up to 3× stored data. R2 is $15/TB with no download fees (announced rise to $18.50/TB in 2027). Both use the S3 API our storage driver already speaks. |
| Email | **Postmark** | Resend | Postmark separates transactional mail into its own stream and is known for deliverability of password-reset style mail. Resend has a larger free tier (3,000/month) and is cheaper at higher volumes. |

## Estimated monthly cost

| | Pilot | Growth | Notes |
|---|---|---|---|
| WorkOS AuthKit | $0 | $0 | Under 1M MAU. SSO for a large customer would add ~$125 per connection. Clerk: $0 pilot; Pro ~$25/month if needed. |
| Render web service + Postgres | ~$25–60 | ~$250–500 | Postgres from ~$6/month (small); production sizes with point-in-time recovery cost more. Growth assumes 2+ API instances and a larger database. Verify plan sizes. |
| Backblaze B2 storage (primary) | ~$2 | ~$175 | 300 GB and 25 TB at $6.95/TB. |
| Second copy (backup) | ~$5 | ~$175–460 | Second B2 region or Cloudflare R2. Required: one provider is not a backup. |
| Postmark | $0–15 | ~$50 | 10,000 emails $15/month entry plan. Resend: free under 3,000/month, $20 for 50,000. |
| **Total (estimate)** | **~$30–80** | **~$650–1,200** | |

**Storage pricing check.** The extra storage add-ons cost customers $3 per 50 GB ($60/TB), $5 per 100 GB ($50/TB)
and $10 per 250 GB ($40/TB). Raw storage with one backup copy costs roughly $14–35/TB, so add-ons cover storage
cost at every size. Thumbnails and previews add roughly 5–10% that we do not bill for (approved).

## Keeping providers replaceable

- **Sign-in:** our tables keep our own user ids; `user_identities` maps a provider's user id to ours (built in
  milestone 5). Changing provider means a new client next to `apps/api/src/auth/workos.ts`; projects,
  records and permissions do not change.
- **Hosting:** one Node process and standard PostgreSQL 16. No provider-specific database features. Backups are
  standard `pg_dump` plus the provider's point-in-time recovery.
- **Storage:** everything goes through the `ObjectStore` interface; the S3 driver works with B2, R2, AWS S3 and others.
  Moving is a bucket copy plus a configuration change. Content-addressed keys make the copy verifiable.
- **Email:** planned as a small adapter (provider HTTP API or plain SMTP), so the provider can change with configuration.

## Staging (milestone 5)

About **$15–17/month** on Render (web service starter, Postgres basic-256mb, two cron jobs); B2 and WorkOS $0 at
this size. Details and the approval step: [founder-checklist.md](founder-checklist.md), Part 0.

## Before pilots (needs approval)

1. Apply staging and pass the real-device tests ([device-testing.md](device-testing.md), staging section).
2. Email adapter once Postmark is set up (invites and storage alerts by email).
3. Production environment: WorkOS production keys, larger Postgres plan with longer recovery window, second B2 region for a file copy, a domain.
4. Rehearse device key rotation on staging (`docs/runbooks/device-key-rotation.md`).
5. Secrets live in Render (generated) and the password manager, with an offline copy of `DEVICE_KEY_SECRET` and `BACKUP_ENCRYPTION_KEY`.

## Sources

- Clerk pricing explainer: https://clerk.com/articles/clerk-pricing-explained and Markaicode summary: https://markaicode.com/pricing/clerk-pricing/
- WorkOS pricing: https://workos.com/pricing
- Auth0 pricing: https://auth0.com/pricing
- Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/ and 2027 change reporting: https://www.networkworld.com/article/4259084/cloudflare-raises-r2-storage-rates-by-23-putting-cloud-budgets-under-pressure.html
- Backblaze B2 pricing: https://www.backblaze.com/cloud-storage/pricing and https://upstash.com/blog/backblaze-b2-pricing-explained-2026
- Render / Fly.io / Railway with managed Postgres: https://www.prisma.io/blog/app-hosting-platforms-with-managed-postgres-2026
- Postmark vs Resend: https://www.costbench.com/compare/postmark-vs-resend/ and https://dev.to/devtoolpicks/resend-vs-postmark-vs-mailgun-for-solo-developers-in-2026-5ddf
