# ZATCA Phase 2 — what is tested, what is missing, and the build plan (2026-12-04)

Checked against ZATCA's published documents: E-Invoicing Detailed Guidelines, XML Implementation Standard (UBL 2.1 +
KSA extensions), Security Features Implementation Standard, Data Dictionary and the BR-KSA business rules, and the
Fatoora API (Developer Portal user manual). What exists today is in `docs/modules/tax-and-invoice-templates.md` › ZATCA.

## 1. Test run, 2026-12-04

| Check | Result |
|---|---|
| `tests/zatca-*.test.ts` (5 files, 19 tests: XML, hash vs independent C14N, signing, QR, fit, per-shop units, monitor, mocked API) on a throwaway DB | all pass |
| `pnpm zatca:sandbox` — the app's own code against ZATCA's developer sandbox: onboarding, 6 compliance samples, 7 real-shaped bills (discount, exempt + zero-rated, Arabic, credit note, export, shipping, round-off), production CSID, live reporting + clearance, a second branch unit | 22 / 22 accepted, no warnings |
| `pnpm typecheck` | clean |

So what is built is correct. The gaps below are features ZATCA defines that the app does not do yet.

## 2. Gaps — compliance (a real bill can be wrong or rejected)

| # | Gap | ZATCA rule | Today | Fix |
|---|---|---|---|---|
| C1 | **Rejected bill can't be corrected.** "Queue again" re-sends the same signed XML, which ZATCA rejects again. | A rejected invoice must be fixed and issued again (new UUID / ICV, same bill). | Retry only | "Fix and sign again": after the seller / buyer data is fixed, re-sign the bill as a new ICV in the chain, keep the rejected version in history. |
| C2 | **B2B buyer address is made up** ("-", "0000", "00000") when the customer has none. | BR-KSA-63: standard invoice to a Saudi buyer needs street, 4-digit building, district, city, 5-digit postal code. | Placeholder | Structured national-address fields on the customer, checked before a B2B bill is saved; the POS asks for them. |
| C3 | **B2B buyer without a VAT number** (a company with only a CR) becomes a simplified invoice. | Standard invoice with buyer ID (BR-KSA-14: CRN, MOM, MLS, 700, SAG, NAT, GCC, IQA, PAS, OTH). | Simplified | Buyer ID type + number on the customer; "B2B" decided by VAT number **or** buyer ID. |
| C4 | **Exports** are reported as simplified with VATEX-SA-32. | An export is a *standard* invoice with the export flag (InvoiceTypeCode name `0100100`), buyer abroad, no buyer VAT needed. | Simplified | Export flag from the customer (`gstType = export`) → standard + export flag, cleared. |
| C5 | **Clearance switched off (HTTP 303).** | When ZATCA turns clearance off, standard invoices must be *reported* instead. | Treated as a failure | On 303, report the same XML with `Clearance-Status: 0`. |
| C6 | **Non-SAR bills**: the SAR TaxTotal repeats the foreign amount. | BR-KSA-68: tax total in SAR at the exchange rate. | Wrong for USD / AED bills | Exchange rate on the bill → SAR TaxTotal converted. |
| C7 | **Payment means** is always 10 (cash). | BT-81 should say how it was paid (10 cash, 48 card, 30 / 42 transfer, 1 other / credit). | Always cash | Map from the bill's payment methods. |
| C8 | **Education / healthcare to citizens** (VATEX-SA-EDU / HEA) need the buyer's national ID. | BR-KSA-49. | Not checked | Ask for the national ID when such a line is billed. |
| C10 | **A note's B2B / B2C kind came from the customer's record at the time of the note**, so a note against a B2B bill became B2C if the VAT number was removed since (and the other way round). | E-Invoicing Detailed Guideline §4.3: "The type of credit/debit note follows the type of invoice that they are issued against"; the buyer is the bill's. | ✅ Fixed 2026-12-07 | A credit note (return, price-only), debit note or advance refund takes the kind, export flag and buyer VAT / other ID from its bill's signed XML (`lib/zatca/parent.ts`); the customer's record decides only when ZATCA never had the bill. A device that can't issue the bill's kind refuses the note before it is saved. |
| C11 | **KSA-5 (supply date) on a standard note was the note's date.** | Data dictionary: on a credit / debit note KSA-5 "acts as the original supply date". | ✅ Fixed 2026-12-07 | A standard note's ActualDeliveryDate is its bill's date. |

## 3. Gaps — document types ZATCA has and the app can't issue

| # | Document | ZATCA | Fix |
|---|---|---|---|
| D1 | **Debit note** (383): price raised after the bill | Required to be possible | "Debit note" on a signed bill (amount / lines, reason), signed and sent like a bill. |
| D2 | **Credit note without a return** (price reduction, discount after sale) | 381 with reason | "Credit note (price only)" — no stock movement. |
| D3 | **Advance-payment invoice** (386) and the final invoice that deducts it (PrepaidAmount + prepayment line) | Required when an advance is taken on a B2B / B2C supply | Bill the advance as 386 when taken; the final bill lists it. Ties to the existing customer advances. |
| D4 | Summary invoice (monthly B2B), self-billing, third-party billing, nominal supply (flags in InvoiceTypeCode name) | Optional — only for businesses that use them | Later, on request. |

## 4. Gaps — device / certificate life cycle

| # | Gap | Fix |
|---|---|---|
| L1 | **Certificate renewal** keeps the device: `PATCH /production/csids` with a new CSR + OTP. Today the only way is to set the device up again (new chain from ICV 1). | "Renew certificate" on the device row (OTP from the Fatoora portal); keeps ICV and PIH. |
| L2 | **Local check before sending** — no rule check before signing, so mistakes are found only by ZATCA. | A pre-flight check of the BR-KSA rules we can test locally (seller / buyer address, IDs, VATEX, totals) when the bill is saved; the problem is shown at the till, not a day later. |
| L3 | **Archive download** — XML must be kept 6 years and shown on audit. | Bulk download of a period's signed / cleared XML as a ZIP from the Bills tab. |
| L4 | **Simulation portal run** with a real taxpayer OTP. | Needs the client's OTP — one guided run before going live. |

## 5. Monitoring — what exists and what to add

Exists: Monitor tab (alerts, figures, device health, ZATCA messages + hints, chain check), Bills tab (filters, details,
Send now, CSV), certificate warning on the dashboard.

| # | Add | What it shows |
|---|---|---|
| M1 | **Notifications** | Owner gets a notification (in-app + email / WhatsApp where set up) when: a bill is rejected, a B2C bill is still not reported after 12 h (24 h deadline), a device keeps failing, a certificate is within 30 / 7 days. Once per problem, not per bill. |
| M2 | **24-hour deadline timer** | Each waiting simplified bill shows the time left to report; Monitor counts "due within 6 h". |
| M3 | **Trend chart** | Bills per day by status (accepted / warnings / rejected / waiting) for the range, and ZATCA's answer time. |
| M4 | **Answer time and uptime** | Store ZATCA's response time per send; device row shows average and last-24 h success rate. |
| M5 | **Job queue health** | `zatca_submit` jobs stuck / failed / attempts used, with the last cron run time — catches "the cron stopped". |
| M6 | **Platform monitor (admin)** | One page for us across every Saudi business: devices failing, rejected bills, certificates expiring, last cron run — so support sees a problem before the customer does. |
| M7 | **History of a bill** | Every send attempt with time, HTTP code and answer (today only the latest is kept). |

## 6. Proposed build order

1. ✅ **Phase A — correctness (C1–C8, L2) — built 2026-12-04**: fix-and-resign, buyer national address + buyer ID, exports as standard, 303,
   currency, payment means, pre-flight check. Migration: customer address / ID fields, `zatca_attempts` table.
2. ✅ **Phase B — documents (D1–D3)**, mock-up `docs/mockups/zatca-phase-b.html`:
   - ✅ **B1 (D1, D2) — built 2026-12-04**: "Lower the price" (credit note 381, price only, no stock) and "Charge more"
     (debit note 383, `DBN-`) on a signed bill; a money-only credit note is refused while Phase 2 is on (it must name a
     bill — the mock-up's bill picker on the ledger screen was not built; the message sends the user to the bill).
   - ✅ **B2 (D3) — built 2026-12-04** (`services/advance-post.ts`, migration `0077_zatca_advance`): advance invoice
     386 (`ADV-`) when an advance is taken, deducted on the final bill. As built, beyond the plan below:
     - Order deposits: an order bill is signed only after the deposit has moved onto it (`saveSaleTx` `signLater`,
       `signSaleTx`), so the deduction is in the signed XML. A split receipt (cash + card) makes one ADV.
     - A bill never deducts more than the ADV still holds (its total, less credit notes and what earlier bills took).
       What a bill deducted is kept on it (`documents.meta.zatcaPrepaid`) for the VAT return, the bill page and print.
     - Credit notes also when the advance's money is voided: cancelling a receipt voucher (`cancelMoneyVoucherTx`),
       cancelling an order with a deposit, refunding a cancelled bill's sole payment (`refundVoidedAdvancesTx`).
       Editing a payment that has an ADV is refused (give it back, record it again).
     - Not invoiced: an investor's money locked for investments; money moved into the wallet from a return.
     - VAT picker on Add funds (wallet) and Receive payment (customer); repair / rental / order deposits and online
       payments take the standard rate (no picker there yet).
     - Not in the generic Tax report / GST reports — only the VAT return counts advances.
   - B2 plan as written before building:
     - *What an advance is here*: a customer payment not set against a bill (the wallet, `customer-balance.ts`). New
       money only: wallet top-up (`wallet.ts`), money received beyond the bills (`settle-post.ts`), a repair / rental
       advance (`shop-common.takeMoney`, purpose `payment`), a sales-order deposit (`sales-orders.ts`), an online payment
       kept as an advance (`online-pay.ts`). Not: security deposits (purpose `deposit`, refundable, not a supply), money
       moved into the wallet from a return or a rental deposit (no new money — no VAT is due on it).
     - *Document*: a new `documents.type = 'advance'` (migration: the type check, `payments.advance_doc_id`), number
       series `ADV-`. One line "Advance payment — <what for>" at the amount received, VAT from the category picked on
       the receive screen (default the business's standard rate; zero-rated / exempt offered). Not a sale: reports and
       the customer balance keep reading the payment, as today. Signed and sent as 386 in the same transaction.
     - *Using it*: a bill that takes money from the wallet (`meta.walletPaid`) or an order's deposit lists, per advance
       invoice behind those payments, a prepayment line (DocumentReference 386, the used part's taxable amount and VAT,
       KSA-31 / KSA-32, one line per VAT category, price / net / VAT all 0 — BR-KSA-82) and `PrepaidAmount` = Σ KSA-31 +
       Σ KSA-32 (BR-KSA-80). The bill keeps its full net, VAT breakdown and VAT total (BT-110, QR tag 5) and
       TaxInclusiveAmount; PayableAmount = TaxInclusive − Prepaid, and QR tag 4 is that amount due (the sandbox warns
       invoiceTotal_QRCODE_INVALID otherwise, though the SDK sample shows TaxInclusive) (XML Implementation Standard v1.2
       §9.5, SDK "Advance Payments" samples). A prepayment line's category needs a breakdown group even at 0.00. Part of
       an advance can be used (Detailed Guideline §8g); the rest stays. The 386 itself is an ordinary invoice under
       code 386 (`name` 0100000 / 0200000), no BillingReference.
     - *Giving it back* (wallet withdrawal, a voided advance): a credit note against the ADV for that part (type
       `advance`, sub type `refund`, 381 with BillingReference to the ADV).
     - *VAT return*: output VAT counts the advance's VAT in the period it was received, less the part deducted on bills
       and refunded.
     - *Screens*: VAT category on the receive screens (mock-up §4), "Less advance ADV-…" on the bill, an *Advance
       invoices* filter in Settings › ZATCA › Bills, print titled "Advance tax invoice / فاتورة دفعة مقدمة".
3. **Phase C — life cycle (L1, L3):** certificate renewal, XML archive ZIP. *Done 2026-12-04* (mock-up
   `docs/mockups/zatca-phase-c.html`):
   - *Renew certificate* (L1) on each active device in Devices & setup — primary when 30 days or fewer are left; the
     expiry alert, the dashboard notice and the HTTP 401 hint point to it. One OTP from the Fatoora portal ("Renew
     existing CSID"); a new key and CSR are made on the server (same CN / serial / OU / invoice types) and sent with
     `PATCH /production/csids` (header `OTP`, Basic auth with the current production CSID). The device keeps its
     counter (ICV) and chain (PIH); key, CSR, CSID, secret and certificate change together, or nothing changes when
     ZATCA refuses. Logged as `zatca / renewed` (old and new expiry). `services/zatca.ts zatcaRenew`.
   - *Download XML archive (ZIP)* (L3) on the Bills tab: from / to, shop, device, which XML — *What ZATCA holds*
     (default: the cleared XML for B2B, ours for B2C), *Ours as signed*, or *Both* (`.cleared.xml` beside ours). The
     dialog shows the bills (B2C / B2B), the size, rejected (included, marked in the index) and not signed (not in the
     archive). One file per bill, `<shop>/<bill no.>_<UUID>.xml`, plus `index.csv` (bill, date, kind, type, counter,
     UUID, hash, status, total, VAT, file). At most 10,000 bills a file. Streamed from the database page by page with a
     store-only ZIP writer (`lib/zip.ts`), so it fits the Worker's memory. Each download is logged as `zatca /
     xml_archive` (period, shop, device, which, bills). `services/zatca-archive.ts`, route `/settings/zatca/archive`.
   - Not done: a Monitor reminder for a month whose archive was not downloaded (the button only).
4. **Phase D — monitoring (M1–M7):** notifications, deadline timer, charts, response times, job health, admin monitor,
   send history. *Done 2026-12-04* (mock-up `docs/mockups/zatca-phase-d.html`, `services/zatca-watch.ts`, migration
   `0079_zatca_watch`). M7 (every send, `zatca_attempts`) and the stored answer time were built in Phase A. As built:
   - *M1 notifications*: an hourly job `zatca_watch` (enqueued by `/api/cron` in every database) looks at each business
     with a live (production) device and emails the business's system-role users and anyone with Settings › Business:
     a rejected bill (per bill), B2C bills over 12 h (once a day), B2B not cleared over 1 h (once a day), bills not signed
     (once a day), a device that can't reach ZATCA (per outage), a certificate at 30 / 7 days / run out. What was told is
     kept in `zatca_notices` (business, key), so each problem is mailed once; nobody to tell → nothing recorded. In the
     app: the dashboard notice now lists every red Monitor alert (not only the certificate). WhatsApp: not built — it
     needs an approved Meta template per business.
   - *M2*: waiting B2C bills show "21 h left" / "3 h late" (red under 6 h) on the Bills list and panel; the Monitor
     counts "Due within 6 h" (with "past 24 h"). `lib/zatca/deadline.ts`.
   - *M3*: "Bills per day" stacked bars (accepted / warnings / rejected / waiting) for the period, with ZATCA's average
     answer time and the slowest day.
   - *M4*: the device table's "Last 24 h" column — share of sends ZATCA answered (200–499 but 401 / 403 / 429) and
     average answer time (24 h, else 7 days); red under 90 %.
   - *M5*: "Sending queue" card — queued, oldest waiting, stuck (running > 10 min), given up (7 days), when the
     background run (the `zatca_watch` tick) last ran. Red alerts when it hasn't run for 2 h on a live business, or when
     jobs are stuck / given up.
   - *M6*: Super admin › ZATCA (`/admin/zatca`, under Devices & connections): every business with a device, from the
     control database and each own database, worst first — failing devices, waiting (oldest), past 24 h, rejected
     (30 days), certificates ≤ 30 days, background run, given-up sends. Website only (Super admin is not in the desktop app).

UI changes (Bills / Monitor / customer form / POS prompts) get a mock-up first, as before.

## 7. Send times — straight away or at set times (asked 2026-12-05, built)

Some shops want bills sent to ZATCA together at set times of the day (for example once at night) instead of one by one.
Signing never needs the internet, so only the *sending* waits.

- **Setting:** Settings › ZATCA › Seller details › *When bills are sent to ZATCA*: **Straight away** (default) or **At
  set times of the day** (up to 6 times, shop time zone). Kept in `businesses.settings.zatca.sendSchedule`
  (`{ mode, times }`), so it syncs to every PC and tablet. Logged (`zatca` / `send_schedule`). No migration, no new
  permission (`settings.business`).
- **Rule** (`lib/einv/send-schedule.ts` → `sendAt`): a **B2C** bill's `zatca_submit` job gets `run_after` = the next set
  time, but **never more than 20 hours after the sale** (`LATEST_SEND_HOURS`) — ZATCA's limit is 24 h, 4 h are kept for
  retries. **B2B** (standard, clearance) has its own choice (asked 2026-12-07): **Straight away** (default, recommended)
  or **At the set times** — so a shop can run B2B now + B2C at set times, both at set times, or B2B at set times + B2C
  now. Kept as `sendSchedule.b2b` (`"instant" | "scheduled"`); `scheduleOfKind()` picks each bill's schedule. ZATCA has
  no 24-hour rule for B2B — clearance comes before the buyer may have the invoice — so while a B2B invoice waits it
  prints as *awaiting clearance*, and the settings card warns about that when the option is picked.
- **Offline:** the job sits in the device's own database (each PC / tablet is its own EGS unit). A device that is off
  or offline at the set time sends on its next cron run once it is back (desktop: every 5 min; Android: while the app
  is open). Changing the schedule doesn't move bills already waiting.
- **Send now** (Bills tab, device row, *Send again*) always sends straight away.
- **Monitoring:** a bill only waiting for its time (job queued, never tried, `run_after` in the future —
  `WAITING_FOR_ITS_TIME`) is not "waiting more than 12 hours" in the Monitor alert or the hourly watch email; once its
  time has passed without a send it counts again. The same goes for the "B2B not cleared yet" alert and watch email. The Sending queue card shows "N B2C bills waiting for the set send
  time — next at …". The 24-hour clock (h left / due within 6 h / late) is unchanged.
- Tests: `tests/send-schedule.test.ts` (the rule, time zones, the 20 h cap), `tests/send-schedule-db.test.ts` (job held
  until the time, no overdue alert while held, overdue once the time has passed; B2B now while B2C waits, then B2B
  held at the set times with no "not cleared" alert while it waits).
- Not yet: an Android background task (WorkManager) to send at the set time while the app is closed.

## 8. Bills signed on a test device — "Sign again on Production" (asked 2026-12-05, built)

Compared with the aipos ZATCA module, which has *Delete testing invoices* (it drops the ZATCA records of bills sent to
the developer portal / simulation, so they sync again in core mode). Here a bill signed on a **Developer sandbox** or
**Simulation** device stayed signed with the test certificate after a Production device was set up: never in ZATCA's
live system, not picked up by "Sign missing bills", and locked against edits.

- **Which bills** (`services/zatca.ts TEST_SIGNED_SQL`): signed on a unit whose env isn't `production`, in a shop that
  now signs on a Production unit (chosen as `unitForShop` does: the shop's own active unit, else the business-wide one).
  A shop that still signs on its own test device is left alone. `zatcaTestSigned` counts all test-signed bills and the
  ones ready.
- **Sign again on Production** (`zatcaResignTestBills`, Settings › ZATCA › Devices & setup, card at the top): oldest
  first (200 a press), each in its own transaction — the pre-flight check, the test signature moved to `zatca_versions`
  (the bill's history), signed on the Production device (new UUID, next counter in the live chain) and queued for ZATCA
  under the send times. A bill that fails (missing buyer details, …) keeps its test signature and is listed in the
  message; the rest go on. Logged `zatca / resigned_production`.
- **Monitor**: a red alert "N bills were signed on a test device …" linking to the button. Before a Production device
  exists the Devices card says to set one up first.
- Not done: unlocking test-signed bills for edit / cancel (editing doesn't re-sign, so the bill would drop out of
  ZATCA); a bill printed while on a test device carries the test QR until it is signed again.
- Tests: `tests/zatca-test-bills.test.ts`.

## 9. PCs and the website — every PC's bills seen in the cloud, sent from there when a PC is offline (asked 2026-12-08, built)

Before: each PC was its own EGS unit and every ZATCA table was local to it (sync `LOCAL_TABLES`). The website saw a PC's
bills but nothing about their ZATCA side (status, errors, device, QR); a reprint there carried the Phase 1 QR; a bill
whose PC stayed offline never reached ZATCA; and a website (or another PC) with its own device counted every other PC's
bills as "not signed" — **Sign them** signed them a second time and sent a second invoice for the same sale.

- **Only own bills sign** (`services/zatca.ts OWN_NODE_SQL`): a bill signs only on the node that made it
  (`documents.origin_node` = `sync_node()`, the placeholder `L`, or empty = before sync). `MISSING_SQL` (the "not signed"
  count, tab and button), `zatcaSignTx`, `unitForShop`, `TEST_SIGNED_SQL`, retiring units and renewing use this
  database's own units only (`zatca_units.node is null`).
- **Up** (`lib/sync/zatca-up.ts`, end of each sync run after the bills themselves): the PC's units — details, counter,
  last hash, certificate and the **production login (token + secret)**, never the private key — then its signed bills
  (XML, hash, QR, status, ZATCA's messages, cleared XML, its send time), replaced versions and sends, to
  `POST /api/sync/zatca` (device token; `services/zatca-remote.ts syncZatca`). The website keeps them in the same tables
  with `node` = the PC (S1…) and `node_name`; rows refer to bills and shops by `uid`. What went up is marked `up_at`
  (a row's version is `coalesce(updated_at, created_at)`); a row whose bill hasn't reached the website yet waits for the
  next run. A website without the endpoint (older version) is ignored — the bills' own sync never fails for it.
- **Sent from the website when overdue** (`queueOverduePcBills`, every cron tick): a PC's bill still waiting
  `CLOUD_SEND_AFTER_MINUTES` (60) after it was signed or after its send time goes to the ordinary `zatca_submit` job,
  which sends **the same signed XML with that PC's login**. ZATCA can't get two invoices: a second send of the same UUID
  answers 409, taken as accepted. *Send now* / *Send N waiting now* on the website send a PC's bill at once.
- **Down**: the answer (status, messages, cleared XML + ZATCA's QR, the website's sends) comes back with the PC's next
  run (`applyAnswer`): taken only for the same UUID and never over an answer the PC already has; the PC's own queued
  send job is closed; the website's sends show in the bill's history (`zatca_attempts.node = 'W'`, never sent back up).
  The PC acknowledges; until then a stale "waiting" from the PC never undoes the website's answer (`storeDoc`).
- **Screens on the website**: Bills tab — "Signed on" filter (everywhere / this website / each PC), the PC under
  "Shop · device · counter", the PCs' devices in the Device filter and the XML archive, CSV column; bill panel — "Signed
  on PC …" and why Fix and sign again is on that PC; Monitor — each PC device with "on PC … · copied <time>" (no
  Renew there); Devices & setup — "Units on your PCs" (read-only); the bill page's ZATCA card says which PC signed it.
  Alerts, the owner's hourly email, Super admin › ZATCA, the print QR and credit notes (`lib/zatca/parent.ts`) read the
  copies like their own rows. Each PC still shows only its own devices and bills.
- **Desktop key** (`lib/db/secret-box.ts`): the desktop app had no `DB_CRED_KEY`, so setting up a device on a PC failed
  when sealing its key. A PC (setups A–C) now seals with a key made from its own `APP_SECRET` (OS keychain). Setup D
  writes to the website's database and gets none — set its devices up on the website.
- Refused on the website for a PC's device or bill: Fix and sign again, Renew, set up again, Sign again on Production.
- Migration `0091_zatca_cloud_copy`. Tests: `tests/sync-zatca.test.ts` (PC and website databases: up, not signed twice,
  overdue send with the PC's login, answer down, acknowledged).
- Not done: a PC told to sign again (a rejected bill) from the website — it is fixed on the PC; the website's copy of a
  PC device's chain is checked "as sent up so far".
