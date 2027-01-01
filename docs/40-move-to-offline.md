# 40. Move a company to offline, and back

**Status, 2026-12-16: M1 (the checks, §10), M2 (the move, §11), M3 (going back online, §12) and M4 (companies with several PCs, §13) are built.** Nothing has been tried on a real PC, and nothing is released. Try it with a demo company on real PCs before moving a customer.

Super admin gets a **Move to offline** button. It takes a company from cloud + hub (B) to one shop PC working alone (A), in a safe order, with a way back. C and D companies are first brought to B.

Related: docs/18 §0 "Changing setup", docs/20 (own databases), docs/24 §2 (setup D), docs/36 §9 (ZATCA), docs/39 §12.

## 1. Why the Setup tick boxes are not enough

Today it is done by unticking cloud sync in Super admin › business › Plan › Setup. Gaps:

1. **Only one direction is checked.** `setCompanySetup` checks that PCs *sent* everything (`sendState`). Nothing checks that the shop PC *received* everything, or that no rows are held (`sync_inbox`) or refused (`sync_conflicts`). In a move to offline this is the important direction: the PC's copy is the one that survives.
2. **The website stays open.** A bill made there after the PC's last sync never reaches the PC.
3. **The company stays "cloud"** (`tenant_databases.kind`), so its licence uses the shorter `checkin_days` instead of `offline_licence_days`.
4. **D PCs are not covered.** They hold no data, and keep their saved login until activated again (`desktop/src/licence.ts`).
5. **Other syncing PCs** would each carry on alone with their own copy.

## 2. What the super admin sees

Business › Plan › Setup gets **Move to offline…**, which opens a page with four steps. It can be left and reopened.

| Step | What happens | Can cancel? |
|---|---|---|
| 1. Check | Lists what blocks the move (§3). Choose the shop PC that keeps the data | Yes, nothing changed |
| 2. Close the website | Staff see "This business is moving to its shop PC". PCs keep billing and syncing | Yes, the website reopens |
| 3. Final sync | The shop PC sends and receives the rest, then confirms its counts and a fresh backup | Yes |
| 4. Finish | Super admin types the company name. The company becomes offline; the PC restarts and works alone | Use **Go back online** (§6) |

Billing at the shop PC does not stop, apart from one restart.

## 3. Checks

**Blocks the move**
- More than one active shop with its own hub (offline hubs never see each other).
- No registered PC to keep the data, or its app is too old to send the final report (§4.2).
- Another PC (C) has unsent bills or has not reported. Once sent, those PCs become counters of the shop PC and their registrations are removed.
- The shop PC has rows held or refused by sync, or open sync reviews.
- ZATCA: bills made on the website, or sent by it for the PC, that have no final answer.
- The company has UAE e-invoicing through our provider account (it needs the website).
- The company is on D and no PC has finished downloading (§5).

**Warns, needs a tick**
- Online store, WhatsApp, AI connections, Store API keys and owner's remote view stop.
- Photos and files added on the website are not on the PC (file sync is not built). Show how many.
- Users who have never signed in on the PC: their password will not work there (`users.password_hash` never syncs). List the names.
- No second backup place (USB or Google Drive) is set.
- The plan's offline licence period, with the date the PC must next check in.

There is no "force" for unsent or unreceived data. If the shop PC is lost or broken, that is a restore, not a move.

## 4. How it works

### 4.1 Data (control database)

New table `offline_moves`, one open row per business: `business_id`, `device_id` (PC that keeps the data), `state` (`closing | finished | cancelled | returned`), `from_kind` (`shared` or `cloud`), `setups_before`, `closed_at`, `report` (jsonb), `finished_at`, `by`. Every change is also written with `logPlatform`.

**The saved database address must be kept.** `recordTenant(id, "offline", null, null)` clears `url_sealed`, so it must not be used here. A new `setTenantOffline()` changes only `kind`. A company in the shared database has no `tenant_databases` row: it gets one with kind `offline` and no address, and going back deletes that row.

### 4.2 Closing the website

- `currentTenant()` / `tenantReady()` learn a `moving` reason, shown on `/unavailable`. The sync, licence and ZATCA sync routes must still work in this state, so they ask for the database with an explicit "allow moving" option.
- It must also stop what writes without a person: the cron tick (including the shared database's tick, which covers many companies), web store and Store API, WhatsApp webhook, AI connector, public pay / feedback links, tablets and phones on the website address.
- Requests already running when it closes: wait a short time, then take the website's log position (`logPosition`).

### 4.3 The final report

The PC already ends each sync run with `{ pending, hub }`. Add: its pull cursor, `more`, held rows, refused rows, open reviews, last backup time, app version, and counts with totals per table (bills, payments, stock movements, journal lines, contacts, products).

Step 3 passes only when, in a report made **after** closing:
- the pull cursor has reached the website's closing position;
- nothing is waiting, held, refused or under review;
- counts and totals match the website's;
- a backup was made after the last sync.

The PC may keep billing meanwhile, so compare at a moment when `pending` is false, and retry if a bill slips in.

### 4.4 Finishing

One control-database transaction, after re-running the checks:
1. `kind` → `offline`.
2. Setups → only `offline_hub` for this company.
3. Other PCs' registrations removed.
4. `offline_moves.state` → `finished`.

`kind = offline` already makes the website show "This business runs on its own PCs", refuse sync, and give the longer licence. The PC sees sync is off at its hourly check and offers the restart (`onChecked`, `desktop/src/main.ts`). On first start it shows once: "This PC now holds your only live copy. Set up backups."

### 4.5 The old cloud copy

It stays, closed, and is **never deleted by this button**. Places that skip offline companies need a decision:
- `keepalive.ts` skips them, so a free Supabase project would be paused. Keep pinging while `offline_moves` is `finished` and the address is kept.
- Nightly backups skip them: take one last website backup at step 4.
- Schema updates (`migrateTenant`) skip them: run them when the company goes back online.

## 5. Companies on C and D

Built in M4 (§13). The company first gets one shop PC, and its other PCs become counters. Then it is the normal move.

1. **D only:** the super admin makes one PC the shop PC. It downloads the business and lets go of the cloud database's login. The other PCs stay on the cloud database meanwhile.
2. **C and D:** the super admin makes each other PC a counter of the shop PC. A C PC sends everything first.
3. The normal move: close the website, the shop PC takes the rest, finish.
4. **D only, by hand:** change the password of the PCs' database login afterwards, because an old PC may still hold it. The page says so.

**Bill numbers:** D uses one shared series; a hub uses its own (S1…). Bills after the change carry the hub's series. Tell the customer before starting.

## 6. Go back online

The PC keeps its sync position, and its change log is not trimmed past the last upload (`lib/sync/prune.ts`). So a company moved with this button should be able to go back by restoring `kind` and setups, then letting the PC send everything since the move. That is simpler than A → B for a PC that *started* offline, which stays a manual job.

To prove before offering it:
- A long gap and a large upload (months of bills).
- The website answers `behind` after 30 days if its log was trimmed. It made no changes to this company while closed, so compare with the closing position instead.
- The PC's database was restored from a backup meanwhile: its sync position may be older or missing.
- Own database: run schema updates before the first upload.

The website stays closed until the PC has sent everything.

## 7. Phases

| Phase | What | Done when |
|---|---|---|
| **M1** ✅ built (§10) Reports and checks | Bigger sync report from the PC; Check page (read only) | Super admin sees exactly what blocks a company. Useful on its own |
| **M2** ✅ built (§11), not tried on a real PC. B → A | `offline_moves`, closing the website, final sync, finish, cancel | Tests below pass and a demo company is moved on a real PC |
| **M3** ✅ built (§12), not tried on a real PC. Go back online | §6 | A demo company returns after 30+ days' worth of bills |
| **M4** ✅ built (§13), not tried on a real PC. C and D | Other PCs become counters; D PC becomes the hub | A demo D company moves on a real PC |

M1 needs a **desktop release first**: a PC must run the new app before it can be moved. M2 should not reach customers before M3 works, so that there is always a way back.

## 8. Tests

With two local databases (website and PC):
- Website bill made just before closing arrives on the PC; one attempted after closing is refused.
- Bill made on the PC during the final sync: the move waits, then passes.
- Held, refused, or mismatched rows block finishing.
- Cancel at steps 2 and 3 reopens the website with nothing lost.
- Finish keeps the sealed address; a shared company's neighbours are untouched, including their cron jobs.
- Two super admins press Finish together: it happens once.
- PC offline for days after Finish: it keeps billing, and goes to offline mode at its next check.
- After the move: next bill number, stock, customer balances and day totals equal those before it.

On real PCs: demo company only, then one customer who agreed to go first.

**ZATCA companies stay blocked** until a separate check shows that signing, sending and the PDF work on a PC with no website copy. This includes Darb Al Ebil.

## 9. Decisions

M2 was started without separate answers, so it follows the recommendations. Each can still be changed:

1. **Old cloud copy:** kept until removed by hand. Nothing reminds the super admin yet; keeping an own database may cost money each month.
2. **Who can start a move:** super admin only.
3. **Plan and price:** the company stays on its plan. Finish only changes which setups it may use.

## 10. Built: M1, the checks page (2026-12-16)

**Super admin › business › Plan › Setup › Move to offline** (`/admin/businesses/<id>/offline`; called "Check for offline" in M1). The checks move nothing: the only thing they write is that a PC was asked to count.

- **PC report** (`lib/sync/pc-check.ts`, sent by `lib/sync/client.ts` at the end of each sync run): whether it read the website's changes to the end, rows held, refused or under review, users who can sign in there, last backup, and backup places off the PC. An older app sends the old report, and the page then says to update it. An older website ignores the new part.
- **Counts, only on request.** Check now sets `devices.check_wanted_at` and pings the PC. It counts bills, payments, stock movements, account entries, contacts and products with their totals, once nothing is waiting either way. The website counts its own in the same request (`syncReported`), and both are kept in `devices.sync_detail`. A count is good for one hour.
- **Rules** (`lib/platform/offline-check.ts`, pure) and facts (`services/offline-check.ts`): §3, with these choices. Several shops is a warning, because one shop PC can hold them; a second PC with its own copy blocks. Any active ZATCA unit blocks. UAE e-invoicing blocks with any provider.
- **Database:** migration 0100 adds the two columns on `devices`.
- **Release order:** website first, then a desktop release. A PC can be checked only after it has the new app.
- **For M2:** "received everything" is the PC's word at its last run. Finishing a move must compare its cursor with the website's closing position (§4.3).
- **Tests:** `tests/offline-check.test.ts` (rules), `tests/offline-check-sync.test.ts` (two databases: report, count on request, a missing row found).

## 11. Built: M2, the move (2026-12-16)

Same page, four steps: Check › Close the website › PC takes the rest › Finish. Services: `services/offline-move.ts` (start, cancel, finish) and `services/offline-move-state.ts`.

- **Tables** (migration 0101): `offline_moves` (control database, one open move per business) and `sync_closed` (in the database that holds the business). A PC has both, empty.
- **Closing has two layers.**
  1. No page opens: `getDb()` and `getSession()` answer `moving` for that business, shown on `/unavailable`. Only its PCs' sync and the move itself get through (`withBusiness(…, { moving: true })`).
  2. The database refuses: `sync_capture` raises `BUSINESS_CLOSED` for every insert, update and delete of that business that does not come from a PC's sync, and `claim_jobs` leaves its jobs alone. This covers what does not pass through a page, such as background work in the shared database. Other businesses there are not affected. Exceptions: the `businesses` row (the platform keeps name and plan details there), tables that do not sync, and changes to child rows without a `business_id`; a child row that does change is logged, so it stops Finish until the PC has it.
- **"Received everything" is checked on the website**, not only reported: every transaction that could have started before closing has ended (`closed_xid`), and its log holds nothing that this PC has not read (`closingState`).
- **Finish also needs**, all made after the website closed: a report, matching counts, and a new backup on the PC (compared with the one it had before, so a wrong PC clock does not matter). The backup may be minutes older than the last record received.
- **Finish** does, in one transaction: kind → offline with the saved address kept, setups → only offline hub, other PCs' registrations ended, move → finished. Pressing it twice does it once.
- **Cancel** works until then and opens the website with everything the PCs sent.
- **New block:** online payments that are on, or a payment or refund not finished. A payment after closing would not be recorded.
- **Refused during a move:** activating a PC, changing setups, moving the database or changing its address. After a move, cloud setups can't be switched on with the tick boxes (use Go back online, §12), and a PC is activated only with a key when the company had its own database, because its directory lists all staff.
- **Kept awake:** `keepalive.ts` also pings the old copy of a moved company. Nightly website backups stop, and no last website backup is made at Finish: the old copy itself is the last one.
- **Not built:** the first-start note on the PC ("This PC now holds your only live copy"), and a reminder about the old copy.
- **The PC** stops syncing at Finish, shows a sync error until its next company check (within an hour when online), then offers the restart.
- **Tests:** `tests/offline-move.test.ts`, with a shared and an own database: a save still running at closing, refused writes, skipped jobs, a neighbour left alone, bills made meanwhile, cancel, two people finishing, the licence and counts afterwards. Not tested from §8: stock, next bill number and day totals compared as such; a PC away for days after Finish.

## 12. Built: M3, going back online (2026-12-16)

The same page, for a company that was moved with the button: **Go back online…** (also linked from Plan › Setup). Three steps: Choose the PC › PC sends its data › Open the website. Services: `services/offline-return.ts`; rules: `lib/platform/offline-return.ts` (pure); page: `offline/ReturnView.tsx`. Migration 0102 adds columns to `offline_moves`; its state goes `finished` → `returning` → `returned`.

- **Start** gives back the setups the company had before (and always Hub + cloud sync), its kind, and for an own database the updates it missed. If that database can't be reached or updated, the company stays offline. The website stays closed in both layers of §11 for everybody but the chosen PC's sync.
- **The PC** offers its restart after Company › Sync company details, or within an hour. It then sends everything, and keeps billing meanwhile.
- **Only the chosen PC syncs.** A PC with no data of its own is refused: it would download the old copy, and both sides would then agree without the bills made since. A replacement PC needs the shop PC's latest backup first.
- **A long gap.** Finish notes the website's last change (`read_at`). A PC that had read that far missed nothing, however much the log was trimmed, and goes on from `return_from`. What the platform changed on the business row meanwhile is not sent to the PC; the PC's own settings win.
- **Before opening:** the PC reported after the start, sent and read everything, no row on the website waits for another, and records and totals match. Changes the website refused do not block (they can only be decided in Settings › Conflicts once it is open), but are shown. Also shown: no bill since the move (perhaps an old backup), users added on the PC who have no website login, files that stay on the PC.
- **Opening** removes the company's old queued jobs, so months-old reminders are not sent, ends its other PCs' registrations and opens the website. It happens once. The company can be moved again later.
- **Stay offline** works until then. What was sent already is kept, and the next try sends the rest.

**Two faults found on the way, both fixed:**

1. **A PC restored from a backup could stop uploading new bills, without an error.** The change log is read in order of PostgreSQL transaction numbers, and a new PC's PostgreSQL starts low again. This also concerned ordinary cloud + hub companies. `lib/sync/rebase.ts` numbers the log again during restore; a PC that was restored by an older app is put right at its next sync if its position is still ahead of its PostgreSQL. A PC whose own count has already passed the old position can't be recognised, and changes it skipped before stay unsent; the counts on this page would show them.
2. **A database update that changes rows would have failed for everyone** while one company in the shared database is closed or moved. The app's own updates now pass. `drizzle-kit migrate` does not, so **a migration that updates, deletes or inserts rows must start with** `select set_config('app.sync_apply', 'on', true);`, followed by the statement breakpoint. `tests/offline-return.test.ts` checks this from 0102 on.

**No button for:** a company that was offline from the start (its data was never on the website); opening the old cloud copy when the shop PC and all its backups are lost; a PC restored from a backup made before the move, which lacks records the website has (the page blocks it).

**Tests:** `tests/offline-move.test.ts` runs on from the move, with a shared and an own database: more than one upload page, edits and deletes, a trimmed log, another company's long transaction, settings changed on both sides, wrong and empty PCs, cancel and start again, two people opening, sync both ways afterwards. `tests/offline-return.test.ts` has the rules, `tests/desktop-backup.test.ts` the restore.

## 13. Built: M4, companies with several PCs (2026-12-16)

The same page has a box **The company's PCs** when there is more than one PC, or on setup D. Each PC is shown as shop PC, own copy, straight on the cloud database, counter, or not in use. Services: `services/offline-pcs.ts` (ask, withdraw) and `licensing.ts`; rules: `pcRows` in `lib/platform/offline-check.ts`. Migration 0103 adds `work_as`, `work_as_at`, `counter_of` and `counter_at` to `devices`.

**The button only asks.** The PC hears it at its next company check (within an hour when online, or at once with Company › Sync company details), and a person there must confirm. Until the PC has done it, the super admin can withdraw.

- **Make it the shop PC (D).** Adds Hub + cloud sync to the company; D stays on. The PC's licence says `workAs: "hub"` and no longer lists D, and Quikpair stops giving it the login, so it never has both. The app restarts, downloads the business, asks Quikpair once more whether this still stands, deletes its login and starts again as the shop PC, shared on the Wi-Fi. While it downloads, nobody on the Wi-Fi can reach it. After its first report it can't be withdrawn, because it may have made bills.
- **Make it a counter (C and D).** Only once the shop PC has reported and is shared on the Wi-Fi. The order on the PC (`desktop/src/counter-core.ts`): find the shop PC by its series and business; save nothing more here (`POST /api/hub/close`, the same database refusal as §11, also for tablets using this PC); send until nothing waits; look for the shop PC again; tell Quikpair (`POST /api/licence/counter`, refused while the last report says something waits); switch. If any step fails, the PC opens again and works as before. Its own data stays on it, unused.
- **A counter asks Quikpair nothing.** If it is heard from after the change, someone set it up to work by itself again, and it blocks the move again.
- **More checks on the page:** other PCs with a copy, other PCs on the cloud database, the shop PC not shared on the Wi-Fi, and records stuck on the website (they would never reach the shop PC).
- **At closing** the database refuses a D PC too, so one that kept the login can't save. It can still read the old copy until the password is changed.
- **Going back online** gives the earlier setups back, with Hub + cloud sync. The shop PC stays a shop PC. Other PCs must be activated again.

**Release order:** website, then the desktop app on **every** PC of the company. An older app ignores both requests, and the page keeps saying "Waiting for the PC". D PCs also need the new app because of the database update: theirs refuses a database newer than itself.

**Limits:** a PC that is broken or gone can't become a counter; remove it in PCs & keys, knowing that bills it never sent are lost. Tablets that used another PC must be opened on the shop PC afterwards. Several shops with a shop PC each still have to choose one.

**Tests:** `tests/offline-pcs.test.ts` (C and D from several PCs to one offline shop PC, with each PC's own database), `tests/desktop-counter.test.ts` (the order on the PC, and every failure), `tests/offline-check.test.ts` (rules), `tests/setup-d.test.ts` (the PCs' restricted login saves, and is refused once closed). Not tested: the app's own windows and restarts, and finding the shop PC on a real Wi-Fi.
