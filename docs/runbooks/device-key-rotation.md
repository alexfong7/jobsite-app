# Runbook: device key rotation and recovery

Captures waiting on a phone (photos and receipts not uploaded yet) are encrypted with a per-person key. The server
derives that key from a secret (`DEVICE_KEY_SECRET`), the person's id and the company id. If the secret changes
with no care, waiting captures on phones become unreadable. This runbook avoids that.

**Status:** procedure implemented and covered by automated tests. It must also be rehearsed once on a hosted test copy
with real phones before pilots (needs hosting approval).

## Settings

| Variable | Meaning |
|---|---|
| `DEVICE_KEY_SECRET` | Current secret. At least 32 random characters in production. |
| `DEVICE_KEY_ID` | Short id of the current secret, e.g. `k2`. Default `k1`. Change it every time the secret changes. |
| `DEVICE_KEY_PREVIOUS` | Retired secrets still accepted for opening waiting captures: `k1:old-secret,k0:older-secret`. Must not reuse the current id (the server refuses to start). |

At sign-in (and on every `/api/me`), the phone receives the current key with its id, and the keys for previous ids.
Each capture records which key id sealed it. When the phone unlocks, it re-seals every waiting capture with the
current key, so after one sign-in nothing depends on the old secret any more.

## When to rotate

- Suspected exposure of the secret (urgent, see "Emergency rotation").
- Routine: once a year, or when someone with access to production secrets leaves.

## Routine rotation

1. Generate a new secret: `openssl rand -base64 48`.
2. **Back it up first** in the offline secrets backup (see below), labelled with its new id.
3. Set the new values:
   - `DEVICE_KEY_PREVIOUS` = `<old id>:<old secret>` (plus any entries still inside their retention window)
   - `DEVICE_KEY_SECRET` = new secret
   - `DEVICE_KEY_ID` = new id (e.g. `k1` → `k2`)
4. Deploy. Check `/api/health`, sign in with a test account, and confirm `/api/me` shows the new `deviceKeyId`
   and the old id under `deviceKeysPrevious`.
5. Keep the old secret in `DEVICE_KEY_PREVIOUS` **at least 30 days**. Phones re-seal at their next sign-in; 30 days
   covers people on leave or with a phone left in a truck.
6. After 30 days, remove the old entry from `DEVICE_KEY_PREVIOUS` and deploy. Keep the old secret in the offline backup
   for another 90 days for recovery.

## Emergency rotation (secret exposed)

Do steps 1–4 at once. Then decide on step 5 with the founder: an exposed secret lets someone who also has a person's
phone storage open that person's waiting captures. Shorten the window (e.g. 7 days) and tell crews to open the app
with signal so captures upload. The server-side records are unaffected: the device key protects only the phone's outbox.

## Recovery: a phone shows "Locked with a security key that has been retired"

That capture was sealed with a key that left `DEVICE_KEY_PREVIOUS` before the phone signed in again.

1. Do not tell the person to discard it. The capture is still on the phone, encrypted.
2. Find the key id it needs: the most recently retired one in the backup log (the phone stores the id with the capture).
3. Put that id and secret back into `DEVICE_KEY_PREVIOUS` from the offline backup and deploy.
4. Ask the person to open the app with signal (sign in again if asked). The capture is re-sealed and uploads.
5. Remove the restored entry again after the capture has arrived.

If the secret is not in the backup, the capture cannot be recovered. This is why the backup is mandatory.

## Secrets backup (required before pilots)

- Every current and retired `DEVICE_KEY_SECRET` with its id and the dates it was active, kept in an encrypted offline
  store controlled by the founder (for example a password manager vault with an emergency-access contact).
- The backup is separate from the hosting provider, so losing the hosting account does not lose the secrets.
- Session and database secrets follow the same rule. None of these are shared with any other business's systems.

## What the automated tests prove

`apps/web/src/offline/sync.test.ts` → "device key rotation and recovery":

1. After rotation, waiting captures are re-sealed with the new key at the next sign-in, then upload.
2. A capture whose key was retired before re-sealing is shown as failed with an explanation, and recovers when the key is restored.
3. Captures saved before key ids existed are treated as `k1`.
4. Signing out removes current and previous keys from the phone.

`apps/api/test/m4.test.ts` → "device key rotation (server side)": the server serves the new key id and the previous
keys per person, and refuses a configuration that reuses the current id as a previous id.
