# Managed providers: recommendations and estimated costs

**Status: research only. No account has been created and nothing has been signed up for.** Prices below come from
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

- **Sign-in:** our tables keep our own user ids. The plan is a `user_identities` table mapping a provider's user id to
  ours (see `docs/architecture.md`). Changing provider means a new token check in the sign-in routes; projects,
  records and permissions do not change.
- **Hosting:** one Node process and standard PostgreSQL 16. No provider-specific database features. Backups are
  standard `pg_dump` plus the provider's point-in-time recovery.
- **Storage:** everything goes through the `ObjectStore` interface; the S3 driver works with B2, R2, AWS S3 and others.
  Moving is a bucket copy plus a configuration change. Content-addressed keys make the copy verifiable.
- **Email:** planned as a small adapter (provider HTTP API or plain SMTP), so the provider can change with configuration.

## Before pilots (needs approval)

1. Approve providers (or ask for alternatives). Then create accounts under a BuildTandem business identity, separate
   from any other business, with separate billing.
2. Run the S3 driver against the chosen bucket (it has never touched a real service).
3. Add the sign-in provider and the email adapter (password reset, invites by email, storage alert emails).
4. Rehearse device key rotation on the hosted test copy (`docs/runbooks/device-key-rotation.md`).
5. Store all secrets in the host's secret manager, with an offline backup of `DEVICE_KEY_SECRET` and previous keys.

## Sources

- Clerk pricing explainer: https://clerk.com/articles/clerk-pricing-explained and Markaicode summary: https://markaicode.com/pricing/clerk-pricing/
- WorkOS pricing: https://workos.com/pricing
- Auth0 pricing: https://auth0.com/pricing
- Cloudflare R2 pricing: https://developers.cloudflare.com/r2/pricing/ and 2027 change reporting: https://www.networkworld.com/article/4259084/cloudflare-raises-r2-storage-rates-by-23-putting-cloud-budgets-under-pressure.html
- Backblaze B2 pricing: https://www.backblaze.com/cloud-storage/pricing and https://upstash.com/blog/backblaze-b2-pricing-explained-2026
- Render / Fly.io / Railway with managed Postgres: https://www.prisma.io/blog/app-hosting-platforms-with-managed-postgres-2026
- Postmark vs Resend: https://www.costbench.com/compare/postmark-vs-resend/ and https://dev.to/devtoolpicks/resend-vs-postmark-vs-mailgun-for-solo-developers-in-2026-5ddf
