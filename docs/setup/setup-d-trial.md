# Setup D trial — two PCs straight on a test business's own database

Goal: show that plain Setup D (docs/24 §2.4a) works end to end on real machines before a customer gets it.
Done by the owner (sign-ins to Supabase and the live website are yours); Claude reads the results and logs and fixes
what fails. Use a **test business with its own new Supabase project** — never a customer's database.

You need: desktop app **0.2.8** and the website deploy that refuses the owner's login (step 3.3) on two PCs (ideally one Windows, one Mac), both on the internet; one tablet on the
same Wi-Fi as PC 1 (optional, step 7); about an hour.

---

## 1. A test database (Supabase)
1. Supabase → New project, e.g. `quikpair-setup-d-trial`, region near the shop (Mumbai). Note the database password.
2. Project → **Connect** → copy two addresses:
   - **Session pooler** (port **5432**, user `postgres.<project-ref>`) — for the website (step 2).
   - Keep the page open: the PCs' address in step 3 is the same host and port with another user.
   - Not the transaction pooler (port 6543): it breaks bill numbering locks.

## 2. A test business on the website (Super admin)
1. **Plans** → New plan `Trial · Setup D`: setups allowed = **only "D · Direct to own database"**, 2+ PCs,
   check-in 30 days. (Only D, so the PCs can't fall back to a local database.)
2. **New business** → Data setup **Cloud database** → paste the session pooler address from 1.2 → plan
   `Trial · Setup D` → owner login (a test email). Create.
   - ✅ Pass: the business reaches "Ready"; its Data tab shows the database host.

## 3. The PCs' login
1. Business → **Data** tab → box **Setup D · PCs straight on the database** → *How to make that login*: copy the SQL.
2. Supabase → SQL editor → change the password in the first line to a long random one → Run.
   - ✅ Pass: it runs without "permission denied to create role with BYPASSRLS". (If it fails, stop and send the
     error — this is the one Supabase permission not yet tried.)
3. Back in the Data tab → paste the PCs' address: the session pooler address with user
   `billing_pcs.<project-ref>` and the new password → Save.
   - ✅ Pass: saved, the box shows the host.
   - Also try once with the `postgres.<project-ref>` address: ✅ it must be **refused** ("the database owner's login").

## 4. Activate PC 1
1. Install 0.2.8, open it → activate (sign in with the owner login, or an activation key from the business's
   PCs & keys).
   - ✅ Pass: the app opens on the sign-in page with no "setting up the database" step;
     menu **This PC** shows **"Works on your database: …pooler.supabase.com"** and "Backups: kept by your database provider".
2. Sign in as the owner. ✅ Works (the first sign-in is checked on the website).

## 5. Bill on PC 1, see it everywhere
1. Add 2 products (or use the defaults), make a bill.
2. Open the website (erp.quikpair.com) as the owner → Sales.
   - ✅ Pass: the same bill, same number, appears on the website at once — PC and website share one database.

## 6. Activate PC 2, bill on both
1. Activate PC 2 the same way (a second PC slot). ✅ Same start as 4.1.
2. Open the orders / kitchen board on PC 2, send an order from PC 1.
   - ✅ Pass: it appears on PC 2 within a few seconds without refresh (live updates through the database).
3. Make a bill on PC 1 and right after on PC 2, then again quickly on both.
   - ✅ Pass: one series, no duplicate or skipped number (e.g. 1, 2, 3, 4), stock reduced once per bill.

## 7. Tablet through PC 1 (optional)
1. PC 1 menu → share on Wi-Fi (hub mode as in setup B) → connect the tablet.
   - ✅ Pass: the tablet sends an order; PC 2 and the website see it.

## 8. Changes and failures
| Do | ✅ Pass |
|---|---|
| Website → change a cashier's password | On a PC the old password stops working; the new one works (after one online sign-in). |
| Pull PC 2's network cable / Wi-Fi for a minute, try to bill | A clear "can't reach your business's database" message, no half-saved bill; billing works again after reconnecting (restart the app if needed — note what you saw). |
| Data tab → change the PCs' login (new password in Supabase + save) | Within one renewal (menu → renew licence, or ≤ 6 h) the PCs restart on the new login and keep working. |
| Super admin → PCs & keys → revoke PC 2 | At its next renewal PC 2 stops getting the login. |
| Quit with File → Force stop and quit, reopen | Starts again normally. |

## 9. What to send back
- Pass / fail per step, with a screenshot of anything odd.
- From each PC: **Open logs folder** (start-up screen, or Help) → `boot.log` and `server.log`.
- The step 3.2 error text, if any.

## 10. Clean up
Revoke both PCs, set the business inactive (or delete it), and pause or delete the Supabase project.

---

Known gaps (not part of this trial's pass/fail; docs/24 §2.4a): no on-screen "No connection" chip yet, PCs & keys
doesn't show each PC's last database contact, no offline copy (D+), no Android.
