# Testing on real iPhones and Android phones

Pilot approval needs the offline photo and receipt flow checked on real devices. This cannot be done in the
development container, so it is a checklist for a person with the phones. Everything stays on your local
network: self-signed HTTPS, the local database and fictional demo data. Nothing is published.

## Set up (about 10 minutes)

1. On a computer on the same Wi-Fi as the phones: `npm run db:start && npm run seed`, then `npm run dev:device`.
   It prints an address like `https://192.168.1.20:5173`.
2. On each phone, open that address. The browser warns about the certificate, because it is self-signed.
   - iPhone (Safari): **Show Details → visit this website**.
   - Android (Chrome): **Advanced → Proceed**.
3. Sign in as `mateo@ridgeline.example` / `demo-password-123` (Field). Use `kim@ridgeline.example` on a computer to review.

Limits of this setup: with a self-signed certificate, iPhones may refuse to install the app to the home screen
and may not keep the offline app shell. Capture, the encrypted outbox and upload can still be tested in the
browser tab. A trusted test certificate (or a hosted test copy) is needed to test the installed app; that needs approval.

## Checklist (fill in for each phone)

Record: phone model, OS version, browser, date, tester.

| # | Step | Expected | iPhone | Android |
|---|---|---|---|---|
| 1 | Open a project, tap **Add photos**, take a photo with the camera | Camera opens; save shows "Uploading…", badge returns to "All uploaded" | | |
| 2 | Pick 5 photos from the library at once | All 5 appear; none duplicated | | |
| 3 | Turn on airplane mode, take 3 photos | "Saved on this phone"; badge shows "3 pending"; thumbnails show "Pending" | | |
| 4 | Still offline, capture a receipt from **Capture → Receipt** | Badge shows "4 pending" | | |
| 5 | Switch to another app for 1 minute, come back | Items are still pending | | |
| 6 | Turn airplane mode off with the app open | Each item goes Uploading → Uploaded within a minute; badge "All uploaded" | | |
| 7 | On the computer (Kim), open the project and Receipts | Photos and the receipt are there, once each; "Original" download is full size | | |
| 8 | Offline: take 2 photos, then fully close the browser/app; reopen with signal | The 2 photos upload after sign-in; none lost, none doubled | | |
| 9 | Offline: take 1 photo, **More → Sign out → Sign out anyway**. Sign in as `jordan@ridgeline.example` with signal | Jordan sees no pending items and the photo does not upload under Jordan | | |
| 10 | Sign out, sign back in as Mateo | The photo uploads under Mateo | | |
| 11 | Weak signal (walk to edge of Wi-Fi or use slow network setting) take 3 photos | Some may show "Failed" then retry by themselves, or offer Retry; never duplicated | | |
| 12 | Take a photo, lock the phone straight away, wait 2 minutes, unlock | iPhone: upload resumes only once the app is in front (known limit). Android: note what happens | | |
| 13 | Rotate the phone; take a portrait and a landscape photo | Both show the right way up in preview and on the computer | | |
| 14 | HEIC (iPhone "High Efficiency" camera setting) | Upload works; the original is kept as HEIC, the preview is JPEG | | |
| 15 | As Mateo, open Alder Street ADU → **Inspections** → Rough electrical; tick a correction | The tick stays after closing and reopening; Kim sees it on the computer | | |
| 16 | Record a result (Pass) on Framing; attach a photo from the camera with **Photo** | Status becomes Passed; the photo appears under "Photos and reports" | | |
| 17 | Open **Schedule** | Scheduled inspections show with a square marker and the time window | | |
| 18 | Kim: open a photo → **Copy to share (no location)**; open the file's details on the phone | The copy has no location; the original download still has it | | |

Report anything unexpected with a screenshot of the badge's detail panel (tap the badge).

## Staging tests (hosted, after the founder checklist)

These need the staging address and real phones. Install the app to the home screen first:
- iPhone: Safari → Share → **Add to Home Screen**.
- Android: Chrome → ⋮ → **Install app**.
Then open it from the icon. Use test data only.

| # | Step | Expected | iPhone | Android |
|---|---|---|---|---|
| S1 | From the home-screen app, tap **Continue to sign in**, sign in on the WorkOS page | You come back **into the installed app**, signed in. If it ends in Safari instead, or says "Sign-in took too long", note it: this is the main iPhone risk | | |
| S2 | Open the invite link (sent by email or message) on the phone; continue with the invited email | Joined with the invited role. With a different email: "This invite was sent to a different email address" | | |
| S3 | Airplane mode on, close the app fully, reopen from the icon | The app opens and shows the last projects ("Offline: showing projects from your last visit") | | |
| S4 | Still offline: take 3 photos and a receipt, close the app, reopen, turn signal on | All 4 upload once each; photos show on the computer | | |
| S5 | Shared phone: with 1 photo pending, **Sign out → Sign out anyway**, then sign in as someone else | You must enter the other person's sign-in (WorkOS did not remember the first person); the pending photo is not visible and does not upload under the second person | | |
| S6 | First person signs back in on that phone | The pending photo uploads under the first person | | |
| S7 | Open a photo on the computer, copy its image address, open it 20 minutes later in a private window | The link no longer works (signed links expire) | | |

## Known limit to evaluate later: iPhone background upload

Web apps on iPhone cannot upload in the background. If someone takes photos and locks the phone or switches apps,
uploads pause until the app is opened again. Nothing is lost: captures stay in the encrypted outbox. Options for later:
a small native wrapper (Capacitor or similar) using iOS background transfer, or a reminder when someone leaves with
items pending. No decision is needed for milestone 3; step 12 above measures how much it matters in practice.
