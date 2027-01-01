# 38 — Offline PC backups to Google Drive / S3 (plan, 2026-12-08)

Mock-up: [mockups/desktop-backup.html](mockups/desktop-backup.html).

## 1. Why

A shop on **setup A (offline hub, docs/18 §0)** keeps all its data on one PC and never uses our cloud database. Today
that PC backs itself up into a **folder on the same PC** (`desktop/src/backup.ts`). If the disk dies, the PC is stolen or
it is formatted, the backups go with it. Saudi shops on setup A also keep their **ZATCA device** (private key, invoice
counter, last hash) only on that PC.

The shop wants:

- everything stays on its own PC — no cloud database;
- a copy of the backup goes **off the PC** to a place it chooses: **Google Drive**, **Supabase** (the shop's own
  Supabase project) or an **S3-compatible store** (Cloudflare R2, AWS S3, Backblaze B2, Wasabi, DigitalOcean Spaces,
  MinIO);
- the copy is made at a **set time** (for example 20:00), or by hand with **Back up now**;
- when there is no internet the copy **waits** and goes up by itself when the internet is back;
- ZATCA sending works the same way — already built (docs/36 §7, *At set times of the day*), nothing new there.

## 2. What exists today

| Piece | Where | Gap for this plan |
|---|---|---|
| Daily backup of the PC's database to a folder (newest 14 kept), Back up now, Choose backup folder, Restore | `desktop/src/backup.ts`, `desktop/src/main.ts` (`maybeBackup`, File menu), `scripts/desktop-boot.ts` (`backup` / `restore`) | Only a folder. No fixed time ("about once a day": checked every 6 h, runs when the last is 20 h old). Not encrypted. |
| Website backups: S3 destinations, second copy, AES-GCM passphrase, check, monthly copies, time of day | `services/backups.ts`, `lib/files/backup-store.ts`, `lib/files/backup-format.ts`, docs/31 §A3 | Website only — Settings › Backups on a PC says "use the desktop app's menu". |
| Shop PC dashboard: "last backup", alert "no backup in 2 days" | docs/18 §7h, `desktop/src/hub-probe.ts` | Knows nothing about a copy off the PC. |
| ZATCA send at set times, waits for the internet | docs/36 §7 | Done. |

**Workaround today:** install *Google Drive for desktop* on the PC and pick a folder inside it with **File › Choose
backup folder…**. Google's own app then uploads each file. This plan keeps that working (destination type *Folder*).

## 3. Who gets it

- **Setups A, B and C** (the PC has its own database). Most useful on A; on B / C the website already has the data, but a
  shop may still want its own copy.
- **Not setup D** (the PC uses the business's database directly) — the database's provider keeps backups; Settings ›
  Backups on such a PC stays as today.
- Permission: `settings.backup` (exists). No new module; no plan flag (open question §11).

## 4. The screen — Settings › Backups on the PC

Replaces the "use the desktop app's menu" notice on a PC (setups A–C). The File menu keeps **Back up now** and
**Restore from backup…**, and gains **Backup settings…** which opens this page.

1. **Status strip** — "Last backup 20:00 today · copied to Google Drive 20:01 · R2 waiting for internet (1)". Blue when
   every destination has today's copy; red when no copy has left the PC in 2 days.
2. **When** — *Back up every day at* `20:00` (shop time zone), optional second time (for example `13:00`), *Also back up
   when the app is closed* (on quit, max one per hour). A PC that was off at the set time backs up on its next start.
   *Back up now* button.
3. **Where** — a list of destinations, each with its last copy and a status pill:
   - **This PC** (always on; folder shown, *Change folder*, keeps the newest 14 — as today);
   - up to **two more**: **Google Drive**, **Supabase**, **S3-compatible store** or **Folder** (USB drive, network
     folder, a Google Drive for desktop folder). *Add a place*, *Test*, *Remove*.
   - **Keep**: per off-PC destination, keep N days (7 … 365) + monthly copies for N months (same choices as docs/31).
4. **Lock with a passphrase** (optional, recommended for off-PC copies) — AES-GCM before upload (the website's format,
   `backup-format.ts`). Shown once, "Copy" and "Print" buttons, never stored in plain text. Needed to restore.
5. **Backups** — list: time, size, kind (scheduled / by hand / before restore), and per destination *Copied* /
   *Waiting for internet* / *Failed — reason* (*Try again*). Download / Restore from here.

## 5. How it works

### 5a. Making the file (unchanged)
Electron main runs `boot.cjs backup` at the set time into the PC folder (`backup.ts backupNow`), as today. After the file
is written it calls the local app server: `POST /api/hub/backup-made { file, size, sha256, kind }` (job-runner secret,
like `/api/hub/sample`).

**While it runs** (desktop 2026-12-09): a backup made in the background — the daily / set-time one, *Back up now*, or
the company just closed after a switch (docs/39 §5) — shows how far it has got without stopping anyone: a small strip
over the window's bottom-left corner (*Backing up Al Noor Grocery… 42%*, `desktop/src/backup-strip.ts`), the window
title, the taskbar / Dock progress and the top of the **Company** menu. *Backup of … done* goes after a few seconds;
*Backup of … failed — why* stays until closed (× on the strip, or *Company › Hide the backup message*). Two backups never
run at once: one waits for the other. Closing the app (and switching company, restarting the app server) waits for a
backup still running on the **Backing up…** screen — the database can't stop under it (at most 30 minutes, then the
normal stop goes on).

**The company closed by a switch** is backed up into **its own** backup folder (its `config.json` `backupDir`, else
`companies/<id>/backups`) and its own `lastBackupAt`. Its app server isn't running, so the file can't be reported to
`/api/hub/backup` (and copied off the PC) now: it is remembered in its `config.json` (`pendingReports`, newest 14) and
reported as soon as that company is opened again — then its copies to Google Drive / Supabase / S3 / a folder go up as
for any other backup. Until then that one file is on this PC only.

### 5b. Copying it off the PC (new) — a job per destination
- The app server writes a `backup_runs` row (`target = 'local'`) and **enqueues** one `backup_upload` job per off-PC
  destination (`enqueue()`, jobs table — the normal light-job path; the PC's cron hits `/api/cron` every few minutes).
- The job reads the file from the PC folder, encrypts it if a passphrase is set, uploads it, reads its size back, and
  writes its own `backup_runs` row (`target = 'gdrive' | 's3' | 'folder'`, `target_ref`, `sha256`, `encrypted`).
- **No internet / store unreachable:** the job fails softly and retries with backoff (1, 5, 15, 30 min, then hourly).
  The run shows *Waiting for internet*. Nothing is lost: the file is already in the PC folder.
- Only the **newest** waiting file per destination is uploaded when several piled up while offline (older waiting ones
  are skipped and marked so — a shop offline for a week doesn't upload 7 files at once). *Try again* on a row uploads
  that one.
- Clean-up after each successful upload: keep N days + monthly copies in that destination (`pruneBackups` logic,
  `monthlyIds`). The PC folder keeps its newest 14 as today.

### 5c. Google Drive
- **Sign in with Google** from the PC: the system browser opens Google's sign-in; the app listens on a loopback address
  (`http://127.0.0.1:<port>/oauth`, OAuth for installed apps with PKCE). No password is typed into the app.
- Scope **`drive.file` only** — the app can see and change only the files it created, not the rest of the shop's Drive.
  `drive.file` is a non-sensitive scope: the Google Cloud project needs brand verification, not a security audit.
- The app makes a folder **"Quikpair backups / <business name>"** and uploads there (resumable upload, so a large file
  on a slow line continues after a drop).
- The **refresh token** is sealed (`secret-box`, the PC's own `DB_CRED_KEY` — `desktop/src/secrets.ts credKey`) in the
  PC's database. *Disconnect* revokes it at Google and deletes it.
- Shown: "Connected as owner@…, folder Quikpair backups / Al Noor Grocery, 1.2 GB of 15 GB used". When Drive is full or
  access was removed, the destination goes red with the reason and a *Sign in again* button.
- The OAuth client ID is shipped in the desktop build (an installed-app client; its "secret" is not secret by design).

### 5d. Supabase (the shop's own Supabase project)
- Its own choice in *Add a place*, because shops know it by name. Underneath it is **Supabase Storage over its S3
  connection** — the existing preset `supabase` in `lib/files/presets.ts` and the same S3 driver, so no new upload code.
- Form: **Project URL** (`https://<ref>.supabase.co` — the endpoint `…/storage/v1/s3` and the project ref are worked out
  from it), **region**, **bucket** (default `backups`; *Make it for me* creates a **private** bucket), folder, and the
  **S3 access key + secret** from *Project Settings › Storage › S3 Connection*. The secret is sealed like the others.
- **Never the service-role key**: an S3 access key can only reach Storage, not the project's database or users.
- **Test** = the same write / read back / delete check. A public bucket is refused ("make the bucket private").
- Free plan note shown in the form: 1 GB of storage — about 40 copies of a 25 MB backup; *Keep* defaults to 30 days.
- Optional later (§11 q4): also load each backup into a **Supabase database** so the owner can open the data there —
  not part of DB1–DB3.

### 5e. S3-compatible store
Same form and presets as the website (`StorageForm`, `lib/files/presets.ts`): endpoint, region, bucket, folder prefix,
access key, secret (sealed), path style. **Test** = `checkBackupStore` (write, read back, delete a small file). Uploads use
the existing S3 driver (`lib/files/drivers`).

### 5f. Folder
Any folder the PC can write to: a USB drive, a network share, a Google Drive / OneDrive / Dropbox for desktop folder.
If the folder is missing at the time (USB unplugged) the copy waits like an offline upload.

## 6. Data (PC's own database; never syncs)

Built in DB1 as four tables of the PC's own (migration `0094_pc_backup`, `lib/db/schema/pc-backup.ts`), not the
docs/31 website tables — the website's backups stay as they are:

```
pc_backup_settings  business_id PK, run_at, run_at_2, on_quit, passphrase_sealed, passphrase_set_at
pc_backup_places    slot 1|2 (unique per business), kind supabase|s3|folder, preset, endpoint, region, bucket, prefix,
                    access_key_id, secret_sealed, path_style, folder_path, keep_days, keep_monthly,
                    last_ok_at, last_try_at, last_error            ("This PC" has no row)
pc_backup_files     one row per backup file the shell made: name, path, bytes, sha256, kind daily|manual|quit|restore
pc_backup_copies    file × place: status waiting|uploading|ok|failed|skipped|deleted, offline, key, encrypted,
                    attempts, next_try_at, error
```

- All four are in `LOCAL_TABLES` (`lib/sync/node.ts`): a PC on setup B / C never sends its places or sealed secrets to
  the website, and never receives the website's.
- DB2 (migration `0095_pc_backup_gdrive`) adds kind `gdrive`: `gdrive_account`, `gdrive_folder_id`, `gdrive_folder_name`,
  `quota_used` / `quota_limit`; the refresh token is sealed in `secret_sealed`. A sign-in under way is sealed in
  `pc_backup_settings.gdrive_pending` (state + PKCE verifier, then the result until the place is saved).

## 7. ZATCA device keys and restoring on a new PC

The backup holds the PC's ZATCA device (private key, CSID secret) **sealed with that PC's own key** (`credKey`). A new
PC has a different key, so after a restore it couldn't sign with that device.

- **With a passphrase:** the backup file also carries the PC's `credKey`, inside the encrypted part. Restoring on a new
  PC with the passphrase puts the key back into that PC's secrets (`secrets.bin`), so its ZATCA device keeps signing
  and the invoice chain (counter, last hash) continues.
- **Without a passphrase:** the key is never written into the file. After a restore on a new PC the ZATCA page says
  "Set up this device again" (new OTP from Fatoora); bills keep their numbers and earlier signed bills stay valid.
- The settings screen says this next to the passphrase choice.

## 8. Restore

- **On the same PC:** File › Restore from backup… (as today), plus **Restore** on a row of the Backups list — downloads
  from Google Drive / S3 if the file isn't in the PC folder any more. A backup of the current data is saved first (as
  today).
- **On a new PC (first start):** the welcome screen gets **Restore a backup**: *From a file*, *From Google Drive* (sign
  in, pick the business folder, pick a backup), *From an S3 store* (enter the store, pick a backup). Passphrase if the
  file is locked. Then the app starts on the restored data (setup A).
- The desktop restore learns to **open encrypted files** (docs/31 §A3 "Not done").

## 9. Shop PC dashboard and alerts

- Health tile: "Last backup 20:00 · off this PC 20:01" (docs/18 §7h).
- New alert: **"No copy has left this PC in 2 days"** (no off-PC destination, or all of them failing / waiting). The
  existing "no backup in 2 days" alert stays.
- A destination failing for 24 h (not just offline) shows a red line on Home for users with `settings.backup`.

## 10. Phases

| Phase | What | Notes |
|---|---|---|
| **DB1** ✅ built 2026-12-08 (§12) | Settings › Backups on the PC: set times, This PC folder, **Supabase**, **S3** and **Folder** destinations, upload jobs with retry, passphrase, list with per-place status, dashboard tile + alert | Reuses `backup-store`, `backup-format`, `pruneBackups`. Tests: job waits while offline then uploads; only newest waiting file goes; prune per destination; set time + missed time on start. |
| **DB2** ✅ built 2026-12-08 (§13) | **Google Drive**: loopback OAuth + PKCE, `drive.file`, resumable upload, quota / revoked handling | Google Cloud project + OAuth consent screen (brand verification) before release. |
| **DB3** 🟡 part built 2026-12-17 (§14: Google Drive on both, S3 / Supabase / folder on the same PC, locked files; not the `credKey`) | **Restore from the cloud** (Google Drive, Supabase, S3) on the same PC and on a new PC's first start; encrypted restore; `credKey` inside locked backups (§7) | Test: restore on a fresh install keeps signing with the ZATCA device. |
| DB4 (later) | OneDrive / Dropbox as direct destinations; optionally a **Supabase database** copy (§11 q4) | Only if shops ask; the *Folder* type covers OneDrive / Dropbox today. |

docs/17 is updated with each phase.

## 11. Open questions

1. Should Super admin be able to **require** an off-PC copy for setup A companies (licence flag, red banner until one is
   set)? Proposed: no for DB1, revisit after shops use it.
2. Default time: **20:00** or after closing (for example **23:00**)? Proposed 23:00 with the choice shown on first open.
3. Google sign-in uses **our** Google Cloud project (one consent screen "Quikpair Billing"). OK, or should each dedicated
   server (docs/21) bring its own client ID? Proposed: ours by default, overridable in the build config.
4. **Supabase database copy:** besides keeping the backup *file* in Supabase Storage, should the shop be able to have
   each backup **loaded into its own Supabase Postgres** (read-only copy, the owner opens the data or reports there)?
   It is heavier: it needs the database password, a matching schema version, and a full reload each night. Proposed:
   Storage in DB1; the database copy only if asked for (DB4).

## 12. As built — DB1 (2026-12-08)

- **Shell** (`desktop/src/main.ts`): asks the local server `GET /api/hub/backup?last=` every 2 min whether a backup is
  due (set times in the shop's time zone, missed time on start; no time set = once in 20 h), makes the file, then
  `POST /api/hub/backup {path, kind}`. Falls back to the 20 h rule when the server can't answer. "Back up before
  closing" (at most once an hour, up to 5 min). Menu: Back up now, Backup settings…. The route takes the job-runner
  secret; not on setup D (direct database).
- **Uploads** (`services/pc-backup.ts runUploads`): from the route right after a backup, after saving a place, and in the
  VPS-style cron tick on the PC. A copy is claimed with `FOR UPDATE SKIP LOCKED`; the file's sha256 is checked; locked
  with the passphrase (`backup-format`, `.locked` suffix) when one is set; put with `backup-store` (S3 / Supabase) or
  written to the folder (`.part` then rename). Offline (DNS, timeout, fetch failed, folder/drive missing) → stays
  waiting, retried after 5 / 15 / 30 / 60 min, never counted as failed. Refused → failed, retried hourly up to 24 tries.
  A newer backup skips older waiting copies (only the newest goes). Each place is pruned (keep days + first copy of each
  month for keep-monthly; the newest always stays).
- **Screen** Settings › Backups on the PC (setups A–C; D shows the provider note): status strip, places (This PC +
  two), Add a place (Supabase / S3 / Folder → Test → Save), backups list with a column per place and Retry, times,
  passphrase (made for you or your own, ≥ 12 characters, shown once). Permission `settings.backup`.
- **Shop PC dashboard**: Last backup tile shows "off this PC …"; alert "No copy has left this PC in 2 days".
- **Tests**: `tests/pc-backup-rules.test.ts`, `tests/pc-backup.test.ts` (DB; folder place: offline wait then upload,
  newest-only, encrypted copy, prune, retry).
- **Not yet**: who pressed Back up now isn't recorded; the red line on Home for a place failing 24 h; Google Drive (DB2);
  restore from a place and opening locked files on restore (DB3). The desktop app must be rebuilt to carry migration
  0094 and the new shell.

## 13. As built — DB2, Google Drive (2026-12-08)

- **Sign-in** (`services/pc-backup.ts startGdriveSignIn / finishGdriveSignIn`, `lib/desktop/gdrive.ts`): *Sign in with
  Google* asks the app server for Google's page (PKCE S256, one-time state, `access_type=offline`, `prompt=consent`,
  scope `drive.file` only) and opens it in the PC's own browser. Google sends the browser back to
  `http://127.0.0.1:<port>/api/hub/gdrive` — the PC's own app server, so no separate listener in the shell. Only taken
  from the PC itself (the page's host and the socket address must be loopback; a counter on the Wi-Fi is told to sign in
  on the shop PC). The route swaps the code for a refresh token, reads the account and its space, finds or makes
  **My Drive › Quikpair backups › <business>** (folders tagged in `appProperties`, so signing in again finds them), saves,
  reads back and deletes a test file, and keeps the result until *Save*. The Add a place window asks every 2 s how it
  went; closing it forgets the sign-in and revokes it at Google.
- **Uploads**: resumable, in 8 MB pieces; a piece that drops is asked about (`bytes */N`) and continued from where
  Google has it (4 tries per piece, then the copy waits like no internet). A copy with the same name is replaced.
  Google busy (5xx / 429) → *waiting*; Drive full → *failed*, "free some space"; access removed / expired → *failed*,
  **Sign in again** on the place. A deleted folder is made again. The account's space is read after each copy
  ("Drive 1.2 GB of 15 GB used"). Old copies are deleted by name in the folder (keep days + monthly, as the others).
- **Disconnect** (Remove) and signing in as someone else revoke the old access at Google; copies already in Drive stay.
- **OAuth client**: an installed-app ("Desktop app") client of ours, shipped in `desktop/app.json` as
  `googleDrive: { clientId, clientSecret }` (or `DESKTOP_GDRIVE_CLIENT_ID` / `_SECRET` while developing) and handed to the
  app server as `GDRIVE_CLIENT_ID` / `GDRIVE_CLIENT_SECRET`. A build without it shows Google Drive greyed out. A
  dedicated server (docs/21) can ship its own client the same way (§11 q3).
- **Before release**: make the client in Google Cloud (APIs › Credentials › OAuth client ID › Desktop app; enable the
  Google Drive API), set the OAuth consent screen (app name, logo, privacy policy, scope `drive.file`) and submit it for
  brand verification; until then only test users listed there can sign in. Put the ID and secret into `desktop/app.json`
  and rebuild.
- **Tests**: `tests/pc-backup-gdrive.test.ts` (a fake Google behind `fetch`: PKCE, a forged / reused state, LAN refused,
  resumable upload with a dropped piece, folder made again, busy / full / revoked, sign in again keeps the place, cancel,
  Disconnect revokes).
- **Not yet**: restore from Google Drive (DB3); an upload cut off by closing the app starts again from the beginning
  (the session address isn't kept between runs).

## 14. As built — easier Google Drive set-up, and restoring (2026-12-17)

- **Super admin › Google Drive backups** (`/admin/google-drive`, `components/admin/GdriveSetup.tsx`): the steps to make the
  Google client, the shop's steps, common problems, and the client ID and secret (`platform_settings` `gdrive.client_id` /
  `gdrive.client_secret`, the secret sealed; else `GDRIVE_CLIENT_ID` / `_SECRET` on the server). **Check with Google** sends
  a made-up code: `invalid_grant` = Google knows the client, `invalid_client` = it doesn't.
- **To the PCs:** `/api/licence/check` returns `gdrive: { id, secret }`, `null` (none, or only half filled in) or leaves it
  out when it couldn't be read. The shell keeps it as `gdrive-client.json` in the company's data folder; the app server
  reads it on every use, so no restart and **no desktop release for a change**. It wins over the one in `app.json`.
- **Consent screen:** publish the app ("In production"). On *Testing* only listed users can sign in and their access ends
  after 7 days. Use a Google Cloud project of its own, apart from the YouTube one. A new client ID means every connected
  shop signs in again (`unauthorized_client` → "sign in again").
- **Revoking:** Google ends all of an account's sign-ins to the app, not one token. So signing in again with the same
  account, or closing the window without saving, no longer revokes; changing to another account and *Remove* do, unless
  the other place uses the same account. Another PC on that account has to sign in again (the Remove question says so).
- **Restore on the same PC:** Settings › Backups › **Restore…** = a file, or any copy in a place. `fetchCopy` puts it in the
  company's data folder › `restore`; `desktop.backup.restoreFile` accepts files from that folder only, asks, backs up the
  current data, restores, and empties the folder.
- **Restore on a new PC:** first screen › **Restore a backup** (`/setup/restore`, `services/pc-restore.ts`): a file, or sign in
  with Google and choose the shop and the backup. Only while the PC has no users, only from the PC itself, not for a
  business of the website. The sign-in is in memory only. After it, staff sign in as before.
- **Locked copies** open on restore: the shell asks the passphrase (`static/unlock.html`), `boot.cjs unlock` opens the file
  (passphrase in the environment, never on the command line; exit 5 = wrong one).
- **Not yet:** the ZATCA device key inside locked backups (§7: after a restore on a new PC set up the ZATCA device again);
  picking a backup from Supabase / S3 on a new PC (download it and use *From a file*).
- **Tests:** `tests/pc-backup-gdrive.test.ts`, `tests/desktop-company-check.test.ts`.
