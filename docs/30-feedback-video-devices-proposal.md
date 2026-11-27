# 30 — Proposal: any-device trade-in, repair round 4, feedback, video evidence

Status: **slices A–E built, 2026-11-27** (migration 0057; see §6 and docs/17). Slice F (live streaming) is later. Sources: Quikpair (`~/Herd/Quikpair/Quikpair-Backend`, `-Frontend`, `-App`): `docs/REPAIR_FEEDBACK.md`, `docs/REPAIR_VIDEO_EVIDENCE_PLAN.md`, `docs/YOUTUBE_SETUP.md`, `app/Services/RepairVideos/*`, `RepairFeedbackController.php`, `UsedDeviceController.php`.

## 0. Where we stand vs Quikpair

| Area | Us today | Quikpair | Verdict |
|---|---|---|---|
| Repair core (intake, chips, lock, pattern, batch, parts from stock, outside parts, advance, deliver, warranty, re-entry, refunds, board, reports, tracking page) | Built (modules/repair.md, rounds 1–3) | Same set | **We are ahead**: estimate approval by the customer, signatures, encrypted lock, warranty card, part warranties, real stock/GL |
| Repair gaps | — | Missing/excluded items list, commission agent on repairs, WhatsApp staff bot, video evidence, feedback | Take the useful ones (§2) |
| Used devices | Phones only: IMEI + Luhn, phone checklist, 105 "Used phone" labels | Also phones only, no grading | Go **beyond both**: any device type (§1) |
| Feedback | None | Repairs only: 1–5 overall + 6 aspects, 30-day edit, follow-ups (call / WhatsApp / note), summary page | Build it **for every module** (§3) |
| Video evidence | None | Repairs only: record in browser/app → unlisted YouTube; live via RTMP; platform channel or shop's own; limits per company | Build it for **repair, used devices, rental** (§4) |

## 1. Used devices → "Trade-in / Used devices" for any device

Goal: a shop can buy and resell a laptop, tablet, watch, camera, console, TV, drone, bike — not just phones. Today's money, stock, GST margin scheme and returns already work for any serialised product; only the device description and the checks are phone-shaped.

1. **Device types master** (`device_types`, per business, seeded): Phone, Tablet, Laptop, Desktop, Smart watch, Camera, Console, TV, Audio, Other. Each type sets:
   - **Identifiers**: which of IMEI 1 / IMEI 2 / serial no. / service tag / chassis no. it asks for, which is required, and whether the Luhn check applies (phones only).
   - **Spec fields** (typed list): e.g. Laptop → CPU, RAM, storage, screen size, battery cycles, charger included; Camera → shutter count, lens; Watch → strap size. Stored as `used_device_details.specs jsonb`.
   - **Condition checklist** per type (today's `used_condition_questions` gets a `device_type_id`; null = all types). Phone keeps today's list; Laptop gets keyboard, trackpad, hinges, ports, battery health, display lines, etc.
   - **Default generic product** ("Used laptop – Dell") and default warranty days.
2. **Grading engine** (neither app has it): each checklist answer carries a weight; the score gives a suggested grade A/B/C/D and a **suggested buy price** = model's last sell price × grade factor − refurbish estimate (from settings). Staff can override; override is logged.
3. **Brand → model master** (Quikpair has none): learned from what staff type, with storage/colour variants, so the next buy pre-fills specs and shows "last 5 bought / sold at" for that model.
4. **Wording**: "Used phones" → "Used devices" everywhere (nav, settings, reports, share texts, POS label); "IMEI" shows the type's own identifier label. Shop type "Used-phone dealer" keeps its name but enables all types.
5. **Extra ideas**:
   - **Trade-in on the POS**: customer sells their old device as part payment of a new one — one screen, buy + sale, the buy price applied as a payment on the bill.
   - **Data wipe proof**: a checklist step "Data wiped / account removed (iCloud, Google FRP, BIOS password)" with a photo; refuse to list until done (setting).
   - **Stolen-device check**: field for a CEIR / blacklist check result and who checked; shown on the police register.
   - **Listing ageing price drop**: after N days in stock suggest a lower asking price (never below cost + min margin).

## 2. Repair — round 4

From Quikpair, still missing here:
1. **Missing / excluded items** chip list (beside "Handed in with"): what the customer did *not* give (back cover, SIM tray, stylus…), printed on the job card.
2. **Commission agent on repairs** (a contact who brought the job, % or fixed), as rentals already have.
3. **Device type on the job** from the same `device_types` master as §1, so the problem chips, condition checklist and accessories change with the type (laptop ≠ phone).
4. **Video evidence** (§4) and **feedback** (§3).

New ideas (neither app has them):
5. **Priority + SLA**: Normal / Urgent / Express (with an express charge line), a promised time per problem type from settings, SLA-breach chip on the board and a "breached" report.
6. **QC checklist before Ready**: per device type (powers on, touch, cameras, charging, calls, Wi-Fi…); the technician ticks it, a different user can be required to sign off (setting).
7. **Parts waiting → purchase order**: "Waiting for parts" can raise a purchase order line for the part; receiving it moves the job back to In progress and notifies the technician.
8. **Pickup & drop**: optional doorstep pickup / delivery with an address, slot and rider (rider app, docs/28), charge line on the bill.
9. **Technician time log**: start/stop on the board card; labour report by time spent; feeds commission basis "labour".
10. **Customer-approved extra work**: technician adds a found problem with price → customer approves on the tracking link (reuses the estimate-approval flow).
11. **WhatsApp staff bot** (Quikpair): later, only if the WhatsApp Cloud API is set up.

## 3. Feedback module (new, optional module `feedback`)

One table for every module, so a rating on a repair, a rental, a used-device sale or an ordinary bill all land in one place.

- **Tables**: `feedback_requests` (business, `source` = repair | rental | used_device_sale | used_device_buy | sale, `source_id`, contact, staff member at the time (technician / salesperson), token 32+ chars, sent_at, channel), `feedback` (overall 1–5 required, aspect scores jsonb, comment ≤ 2000, would-recommend yes/no, may-share-publicly yes/no, submitted / edited at, IP hash), `feedback_follow_ups` (channel call | whatsapp | note, outcome, by, at, next follow-up date, closed).
- **Questions per source** in Settings › Feedback: default aspects (repair: quality, on time, staff, updates, value, shop; rental: item condition, hand-over, value, staff; sale: product, price, service). Shops can rename, hide, add.
- **When the link goes out**: on repair Deliver, rental Return/close, used-device sale, and (optional, off by default) every bill — via the existing WhatsApp templates / Cloud API auto-message, with a delay setting and "not more than once per N days per customer".
- **Public page** `/f/[token]` (print group, no login, rate-limited, noindex): stars + aspects + comment, editable for 30 days, the bill / job card download, the shop's contact.
- **Google review nudge** (Quikpair has none): 4–5 stars and "may share" ticked → "Would you post this on Google?" button with the shop's review link (Settings). 1–3 stars never see it and instead create a **follow-up task**.
- **Staff side**: `/feedback` list (stars, source, staff, date, has comment, needs follow-up), summary (average, per aspect, distribution, response rate = rated ÷ requested, NPS from "would recommend"), per-staff ratings report, rating badge on repair / rental / used-device / sale pages and on the contact page.
- **Follow-ups**: low rating → open task assigned to a user, due date, Call / WhatsApp (prefilled apology) / Note, outcome, close. Dashboard tile "Feedback needing follow-up". Not mandatory: a shop can leave follow-ups off.
- **Permissions**: `feedback.view`, `feedback.follow_up`, `feedback.settings`, `feedback.view_all_staff` (else only your own ratings).
- **AI connector**: list / summary / follow-up tools, as Quikpair.

## 4. Video evidence (optional module `video_evidence`)

Recorded proof of the device's state: intake, work, QC, hand-over. For **repair, used devices (buy / sell), rental (hand over / return)**.

- **Record**: in the browser (MediaRecorder) and on the Android app; camera + mic pickers, pause/resume, max length, title, "show to customer". The info bar (shop, job / UD / rental no., stage, staff, running clock in the business's time zone) is **drawn in the browser on a canvas**, so no ffmpeg is needed on Cloudflare Workers.
- **Stage tag**: intake / work / QC / delivery / buy / sell / hand over / return — better than Quikpair, which only keeps the status at the time.
- **Store on YouTube, unlisted**: the server opens a YouTube **resumable upload session** and the browser PUTs the file straight to it (the shop's Google token never leaves the server); the server then checks the video is on the right channel. Fallback when YouTube is not connected: Supabase Storage with a size / day cap (paid add-on).
- **Channel: shop's own or the platform's** ("connect your own or use admin's"):
  - Super admin connects one **platform channel** in Super admin › Video evidence, sets default limits (videos per record, minutes, uploads per day per company — YouTube allows ~100 uploads / day per Google project), and per-company overrides.
  - A business can **connect its own channel** in Settings › Video evidence (Google OAuth through our app, or its own Google Cloud client ID / secret for its own quota). Own channel wins; disconnecting keeps old videos.
  - Tokens encrypted with `lib/db/secret-box.ts`.
- **Customer sees it** on the tracking page `/t/[token]`, the rental quote / agreement link and the used-device buy slip, in a youtube-nocookie embed, only when "show to customer" is on.
- **Live streaming** (phase 2): YouTube live broadcast per record. Android app pushes RTMP itself; the browser can't do RTMP, so web live needs the VPS relay (ffmpeg) — only for VPS / dedicated-server hosting (docs/21), off on Workers.
- **Jobs**: `video_housekeep` (light, VPS cron): finish/fail stalled uploads, retry after YouTube's daily quota resets, delete from YouTube when a record is deleted, playlist adds.
- **Permissions**: `video.view`, `video.record`, `video.publish`, `video.delete`, `video.live`, `video.settings`.
- **Risk to check first**: the browser → YouTube direct PUT relies on CORS for the resumable session URL (works when the session is opened with the page's Origin); prove it with a spike before building the UI.

## 5. Suggested order

| Slice | What | Size |
|---|---|---|
| A | Device types master + any-device used devices + wording + grading + model master | L |
| B | Feedback module (all sources, public page, follow-ups, Google nudge, reports) | M |
| C | Repair round 4: device type on job, missing items, commission agent, priority/SLA, QC checklist | M |
| D | Video evidence: spike → record + YouTube upload (own / platform channel, limits, super admin) | L |
| E | Repair extras: parts → PO, pickup & drop, time log, extra-work approval; POS trade-in | M |
| F | Live streaming (Android RTMP, VPS relay) | L, later |

Each slice: mock-up first (docs/mockups), then migration + `pnpm db:seed` keys, tests, docs/17 update.

## 6. What was built (2026-11-27)

- **A — any device:** device types in Settings › Used devices (`DeviceTypesEditor`; numbers, spec boxes, own checklist, came-with chips, product word, margin, wipe / stolen checks); `used_device_details.device_type / specs / checks`; Buy, register, slips and reports read the type. Docs: modules/used-devices.md › Device types.
- **B — feedback:** modules/feedback.md.
- **C — repair round 4:** device type on the job (its chips), "Not handed in" list, priority (Normal / Urgent / Express → promised time, board order), commission agent ("Brought in by"), QC checklist before Ready (optional second-user sign-off). Docs: modules/repair.md › Round 4.
- **D — video evidence:** modules/video-evidence.md.
- **E — repair extras + trade-in:** technician time log, parts to order (+ the shop-wide Parts to order list), pickup & drop, POS "Trade-in" chip. Extra-work approval was already there (a bill above the estimate stops the job in Waiting approval; the customer approves on the tracking page).

**Later (not built):** F live streaming; trade-in value set off against the POS bill (today the trade-in is its own purchase and pays the customer — the cashier takes it off by hand); parts to order → a purchase order in one click; pickup & drop charge added to the bill automatically (today: add it as labour); customer-visible videos on the rental and used-device public pages (repair tracking page has them).
