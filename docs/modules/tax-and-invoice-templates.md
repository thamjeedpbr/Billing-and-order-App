# Module — Dynamic Tax Engine & Invoice Templates

Two cross-cutting capabilities that must be **data-driven** (configurable by an admin without code changes).

---

## Part 1 — Dynamic tax

### What "dynamic" means here
1. Any number of tax rates and **components** (CGST, SGST, IGST, CESS, VAT, service charge…) per business — data, not code.
2. Product/category carries a **tax category** (e.g. "GST 18 %"), not a hard-coded rate.
3. **Tax rules** decide at billing time which components apply, based on context: business state vs customer place of supply, customer type (registered/unregistered/export/SEZ), document type, date (rate changes on a date), location.
4. Every line stores the **resolved breakup** (component, rate, amount) so reports and GSTR exports need no recomputation, and old invoices keep old rates.
5. Order-level taxes/charges (packing, service charge) go through the same engine.

### Data model (replaces `tax_rates` + `tax_group_members` in doc 03)
```sql
create table tax_components (                   -- the atomic taxes that appear on an invoice
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  code text not null,                           -- 'CGST' | 'SGST' | 'IGST' | 'CESS' | 'VAT' | custom
  name text not null,
  is_active boolean not null default true,
  deleted_at timestamptz
);
create unique index tax_components_code_uq on tax_components (business_id, code) where deleted_at is null;

create table tax_categories (                   -- what a product is tagged with: 'GST 18%', 'GST 5%', 'Exempt', 'Nil'
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  name text not null,
  nominal_rate numeric(7,4) not null default 0, -- display only (18.0000)
  is_active boolean not null default true,
  deleted_at timestamptz
);
create unique index tax_categories_name_uq on tax_categories (business_id, name) where deleted_at is null;

create table tax_rules (                        -- "for category X in situation Y, apply these components at these rates"
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  tax_category_id bigint not null references tax_categories(id) on delete cascade,
  name text,                                    -- 'GST 18% intra-state'
  -- conditions (null = any)
  supply_type text,                             -- intra_state | inter_state | export | sez | any
  customer_type text,                           -- registered | unregistered | any
  location_id bigint references locations(id),
  doc_types doc_type[],                         -- null = all
  effective_from date not null default '1900-01-01', effective_to date,
  priority int not null default 0,              -- higher wins among matches
  components jsonb not null,                    -- [{"component":"CGST","rate":9},{"component":"SGST","rate":9}]
  is_active boolean not null default true
);
create index tax_rules_lookup_idx on tax_rules (business_id, tax_category_id, effective_from);

-- resolved breakup stored per line (and per order-level charge)
create table document_line_taxes (
  document_line_id bigint not null references document_lines(id) on delete cascade,
  component_id bigint not null references tax_components(id),
  rate numeric(7,4) not null,
  taxable_amount numeric(18,4) not null,
  tax_amount numeric(18,4) not null,
  primary key (document_line_id, component_id)
);
-- document_lines keeps: tax_category_id (replaces tax_id), unit_tax (Σ components per unit), line_total
-- documents keeps: tax_amount (Σ), plus tax_summary jsonb [{component, rate, taxable, tax}] for printing
```
Seed for India: components CGST/SGST/IGST/CESS; categories GST 0/5/12/18/28 %; rules per category: `intra_state → CGST r/2 + SGST r/2`, `inter_state → IGST r`, `export|sez → 0 %`. Seed for a VAT country: one component, one rule per category. The engine is identical.

Supporting fields: `locations.state_code`, `contact_addresses.state_code`, `contacts.gst_type` (`regular | composition | unregistered | export | sez`), `documents.place_of_supply_state_code`, `documents.supply_type` (resolved and frozen at finalise), `documents.reverse_charge boolean`.

### Resolution algorithm (`lib/services/tax.ts → resolveLineTax`)
```
input: tax_category_id, doc_date, location, contact (+ shipping/billing address), doc_type, price, tax_mode
1. supply_type = export if contact.gst_type in (export, sez) else (location.state_code == place_of_supply_state ? intra_state : inter_state)
   place_of_supply_state = shipping address state (goods) or billing state, overridable on the document
2. candidates = active tax_rules for category where each condition is null or matches, and doc_date within effective range
3. pick highest priority (ties → most specific: location > customer_type > supply_type)
4. if tax_mode = inclusive: taxable = price / (1 + Σrates/100); else taxable = price
5. for each component: tax = taxable × rate/100 (rounded per business rounding rule) → document_line_taxes rows
6. unit_tax = Σ component taxes; unit_price_inc = taxable + unit_tax
```
No matching rule → error "No tax rule for GST 18 % / inter-state" (admin fixes in Settings), never silently 0 %.

### Reports fed by the breakup
GST sales/purchase by rate and HSN, GSTR-1 sheets (B2B, B2CL, B2CS, CDNR, HSN), GSTR-3B summary, tax component ledger (output vs input per component) — all `sum(document_line_taxes)` grouped, no recomputation.

### Admin screens (Settings → Taxes)
Components · Tax categories · Rules (table with condition columns, "test a scenario" box: pick category + state + customer type + date → shows resulting breakup) · Rate change wizard ("GST 12 % → 18 % from 1 Oct": closes old rule with `effective_to`, creates new one).

### Tax systems (2026-11-24) — `lib/tax-system.ts`
One engine (components → categories → rules, above) runs every country. **Settings › Business › Tax system** picks what sits on top of it; it is stored in `businesses.settings.tax.system` and, when unset, follows the country (India → `gst`, a country with a VAT preset → `vat`, anywhere else → `none`).

| System | Starts with (`seed-defaults.ts seedTaxPreset`) | Screens and prints | Reports |
|---|---|---|---|
| `gst` — India GST | CGST / SGST / IGST / Cess; GST 0 / 5 / 12 / 18 / 28 % by place of supply; Exempt | GSTIN, HSN, GST state codes, GST registration type | GST sales / purchases, GSTR-1, GSTR-3B (`ReportDef.taxSystems: ["gst"]`) |
| `vat` — VAT (generic) | one component named after the preset's tax (VAT, MwSt, TVA, IVA, BTW, GST…); a category per standard and reduced rate (each with an export rule that charges nothing); `… 0% (zero-rated)`; Exempt | the preset's number label (TRN, VAT no., ABN…), "HS code", "State / emirate / region", invoice title | VAT return (`/reports/vat-return`: standard-rated per rate, zero-rated incl. exports, exempt, purchases, expenses with VAT, net payable / refundable; By region = location State, UAE emirates) |
| `none` | nothing | "Tax", the business's own label | — |

**Presets** (`VAT_PRESETS`, data only, rates as at 2026-11 — the business edits them in Settings › Taxes): AE 5 % (TRN, VAT 201), SA 15 % (ZATCA), BH 10 %, OM 5 %, GB 20/5 %, IE 23/13.5/9 %, DE 19/7 %, FR 20/10/5.5 %, ES 21/10/4 %, IT 22/10/5/4 %, NL 21/9 %, ZA 15 %, KE 16 %, EG 14 %, AU / NZ / SG GST 10 / 15 / 9 %. Any other country gets `GENERIC_VAT` (0 % and Exempt; add the standard rate yourself). Adding a country = one line in `VAT_PRESETS`.

**Changing the system** (Settings › Business) seeds the new system's categories next to the old ones — additive and idempotent, nothing is deleted, past bills keep their stored breakup. The tax label moves to the new default only if it was empty or still the old default. Words reach client screens through `CountryProvider tax={taxWords(business)}` → `useTaxWords()`.

**Country gating.** Every add-on switches on the business's country, never on a setting alone (`taxWords(b).country`, `.zatca`, `.uae`): GST only in India (`allowedTaxSystems` — India: GST / No tax; anywhere else: VAT / No tax; Settings › Business refuses GST outside India and VAT in India, and a stored system the country doesn't allow falls back to the country's default); ZATCA only in Saudi Arabia (the Settings › ZATCA tile, the sale page's ZATCA card, signing); VAT 201 and PINT AE only in the UAE (`ReportDef.countries: ["AE"]`, checked in `reports/run.ts canSee`).

**Country add-ons**
- **Saudi Arabia — ZATCA Phase 1** (`lib/zatca/qr.ts`): every sale print (A4 tax invoice, browser receipt, ESC/POS thermal receipt as a native QR via `qrLine`) carries the TLV QR — seller name, VAT number, time stamp (UTC ISO 8601), total with VAT, VAT total — when the business has a VAT number. The receipt is titled "Simplified Tax Invoice".

### ZATCA Phase 2 (2026-11-24) — `lib/zatca/*`, `services/zatca.ts`
Integration phase of Saudi e-invoicing (Fatoora). On when the business is in Saudi Arabia on VAT, **Settings › ZATCA › Phase 2** is ticked and an EGS unit is active; otherwise bills keep the Phase 1 QR.
- **Onboarding** (Settings › ZATCA, `zatcaOnboard`): seller's national address (4-digit building, 5-digit postal code, CRN) → a secp256k1 key (`@noble/curves`; WebCrypto has no secp256k1) and a CSR built by hand in DER (`csr.ts`, `der.ts`: certificate template name per environment, SAN with serial `1-…|2-…|3-…`, VAT number as UID, invoice types `1100`/`1000`/`0100`, address, industry) → `POST /compliance` with the portal's OTP (sandbox: 123345) → the compliance samples (invoice / credit / debit for each kind the unit issues) signed and checked → `POST /production/csids`. Key and secrets are sealed (`secret-box`, needs `DB_CRED_KEY`). Environments: developer sandbox, simulation, production (`api.ts FATOORA_BASE`). Onboarding again retires the old unit of the same shop (or the old business-wide unit) and starts a new chain. The developer sandbox gives every device ZATCA's sample certificate (VAT 399999999900003, `api.ts SANDBOX_VAT`), so a sandbox setup with any other VAT number is refused before anything is sent to ZATCA (`sandboxVatProblem`) — otherwise its compliance samples fail with certificate-permissions and nothing changes; Simulation takes the business's own VAT.
- **Every bill** (`zatcaSignTx`, inside `saveSaleTx` for a final numbered sale and `createSaleReturnTx`): the UBL 2.1 XML (`ubl.ts`: ProfileID reporting:1.0, InvoiceTypeCode 388 / 381 / 383 with name `0100000` standard or `0200000` simplified, ICV and PIH references, two TaxTotals, VATEX codes for Z / E / O lines — the code can be named in the tax category, exports get VATEX-SA-32; the bill discount is spread over line prices) is hashed (SHA-256 of the C14N form without UBLExtensions, the QR reference and cac:Signature), signed (ECDSA over the hash), wrapped in the XAdES signature and given the Phase 2 QR (tags 1–8, plus 9 the CA's certificate signature for simplified bills) — so the receipt already prints it. The unit row is locked (`for update`): ICV +1, PIH = the previous hash (the first is `FIRST_PIH`). Signing never fails the bill: a problem goes to the unit's `last_error`, the audit log, and "Sign missing bills".
- **Per shop (2026-11-28, migration 0061)**: a unit belongs to one shop (`zatca_units.location_id`) or to the whole business (null). A bill signs on its own shop's unit, else on the business-wide one (`unitForShop`; only that unit's row is locked, so shops don't wait for each other), each unit with its own ICV and hash chain from 1. A return signs on its own shop's unit. Each shop may have its own national address (`locations.zatca_address`, Settings › ZATCA › Shop addresses; empty or incomplete = the business address, `sellerAddressFor`): it goes on that shop's CSR, its invoices' seller address and the A4 print. Setting up a shop again retires only that shop's unit; other shops keep signing. "Sign missing" counts a bill once a unit that would sign it was active. A certificate within 30 days of its end shows a warning on Settings › ZATCA and the dashboard (`zatcaExpiring`, `CERT_WARN_DAYS`). Desktop PCs stay their own units. No new permission (`settings.business`). Existing businesses keep their business-wide unit until they set shops up.
- **Company and branch on each device (2026-12-07, migration 0092)**: the device setup form on Settings › ZATCA asks for the device's own legal name, VAT number, CRN, industry and national address (prefilled from that shop's current device, else the business and shop address), as in aipos. They are stored on the unit (`zatca_units.seller`, `UnitSeller`), checked by `unitSellerProblems`, and used for that device's CSR (O, UID, registeredAddress, businessCategory) and for every invoice it signs (seller name, VAT, CRN, address: `sellerOfUnit`). A unit set up before this has no stored details and keeps signing with the business name, VAT number and shop address; set it up again to change them. The Devices table shows each device's company. Renewal reuses the stored details.
- **Bills made on a PC (2026-12-07)**: ZATCA devices and their records are local to each install and are not synced; a PC signs its own bills on its own device. "Sign missing" on the website and the missing count now skip bills whose `origin_node` is another node, so the website no longer offers to sign a PC's bills a second time.
- **Setting a device up on a PC (2026-12-07)**: the device's private key and CSID secrets are stored encrypted with `DB_CRED_KEY`. The desktop app had none, so setup failed with "Something went wrong" *after* ZATCA had registered the device (it shows on the Fatoora portal, but nothing was saved on the PC). Each install now has its own key (`desktop/src/secrets.ts` `credKey`, created once, kept with the OS keychain, passed to its app server), and setup checks that keys can be stored before it sends anything to ZATCA (`assertCanKeepKeys`). A device set up on a PC is tied to that install: a database backup restored on another PC needs its device set up again.
- **Standard vs simplified**: a buyer (not the walk-in) with a valid Saudi VAT number → standard (B2B, **cleared**: `/invoices/clearance/single`, the cleared XML ZATCA returns is kept); anyone else → simplified (B2C, **reported** within 24 h: `/invoices/reporting/single`). A return is a credit note with BillingReference to its bill.
- **Submission**: job `zatca_submit` (light, VPS cron; idempotency `zatca:<doc>`; B2B first). 200 → reported / cleared, 202 → warning, 409 → already there, 400 → rejected (errors kept; Settings › ZATCA › Retry after fixing), network / 429 / 5xx → retried.
- **Signed means final**: a signed bill can't be edited or cancelled (`assertNotWithZatca` in edit / cancel; the buttons are hidden) — correct it with a return. A credit note signed for ZATCA can't be cancelled either.
- **Tables** (migration 0050): `zatca_units` (key, CSR, CSIDs, certificate, ICV, last hash), `zatca_documents` (one per signed document: kind, ICV, PIH, hash, QR, XML, status, ZATCA's warnings / errors, cleared XML). Both are local to each database (not synced, like `number_sequences`) — a desktop working offline is its own EGS unit with its own chain. Since 2026-12-08 each PC also copies its units (no private key), signed bills and answers up to the website, which shows them as signed on that PC and sends a bill the PC left waiting for an hour (docs/36 §9).
- **Amounts match the bill (2026-12-04, `lib/zatca/fit.ts`)**: prices are VAT-inclusive, so for each VAT category the XML keeps the bill's 2-dp inclusive total T and finds the net X with X + round(X × rate) = T (`taxableFor`); leftover cents go to the largest line, and a line whose quantity × 6-dp price can't hit its net gets `cbc:BaseQuantity`. A few totals have no exact X (e.g. 10.00 at 15 %): the halala goes to `PayableRoundingAmount`, so `PayableAmount` is always the bill's grand total. Shipping and other charges are document-level `cac:AllowanceCharge` (reason code SAA for shipping, ZZZ otherwise — BR-KSA-19) in the VAT category of the bill's main supply, with `ChargeTotalAmount`; the bill's round-off is `PayableRoundingAmount`. The books agree (2026-12): in every VAT business `computeTotals` treats shipping and other charges as VAT-inclusive at the principal supply's rate (same pick as the XML) and stores that VAT in `documents.charges_tax` / `charges_tax_rate`; it is part of `tax_amount` and `tax_breakup`, so the ledger posts it as output tax (Charges Collected gets the net), and the VAT return adds it as a standard-rated row. Under GST, charges stay untaxed. Purchases' charges are not split (they are landed cost). Delivery / packing charges of kitchen bills are not covered yet, and the UAE PINT-AE XML still leaves charges out. QR tag 4 = `PayableAmount`. Print and receipt take the taxable and VAT figures from the signed XML (`xmlTotals`), so paper, QR and ZATCA agree.
- **B2B print**: a standard invoice prints the QR from ZATCA's cleared XML (stored in `qr` when cleared, `zatcaPrintable`); until then (offline, queued) it prints the **Phase 1 QR** with the line "Awaiting ZATCA clearance — Phase 1 QR until cleared", and a reprint after clearance carries ZATCA's QR (asked 2026-12-05). A rejected one prints "Rejected by ZATCA — not a valid tax invoice" and no QR. A bill that Phase 2 did not sign (no device, signing failed) prints the Phase 1 QR until "Sign missing bills" signs it.
- **Menu**: a Saudi business sees **ZATCA** in the sidebar's Settings group (`nav.ts` `country: "SA"`), beside Settings › ZATCA e-invoicing.
- **Screens** (2026-12-04, mock-up `docs/mockups/zatca-monitor.html`): Settings › ZATCA (Saudi only) has four tabs.
  - *Monitor* (`?range=` today / yesterday / 7 days / this month / 30 days / all, or from–to): alerts (rejected in 30 days, B2C waiting over 12 h, a device that can't reach ZATCA, B2B not cleared, unsigned bills, certificates within 30 days, test-mode devices with Phase 2 on, Phase 2 off), six figures that open the Bills tab, one row per device (EGS unit) with its health — *Working* / *Failing* (bills sent after its last accepted one keep failing for link reasons: no answer, 401 / 403 / 429 / 5xx) / *Test only* / *No bills yet* / *Replaced* — bills in the period and all time, waiting, rejected, last bill, certificate, and a ⋯ menu (send its waiting bills now, its bills, **Check chain**: ICV 1..n with no gap and each PIH = the previous hash, `zatcaChainCheck`), then ZATCA's messages grouped by code with what to do (`hintFor`). On a phone the devices and messages are cards. Buttons: sign unsigned bills, queue waiting / rejected again.
  - *Bills*: every signed bill (search by bill no, customer or UUID; tabs All / Waiting / Accepted / Warnings / Rejected / B2B not cleared / Not signed with counts; filters date, shop, device, B2B / B2C, invoice / credit note; CSV export `/settings/zatca/export`), a bill opens in the side panel (`?bill=<id>`: device, counter, UUID, hash, previous hash, every message with what to do, Send now); each row also has Send now, the bill, the XML we sent (`/api/zatca/<id>?v=own`) and ZATCA's cleared XML.
  - *Devices & setup*: set up a unit for the business or a shop, the units, shop addresses. *Seller details*: seller card and the Phase 2 switch.
  - Service `services/zatca-monitor.ts`; actions in `settings/zatca/actions.ts` (`settings.business`, no new permission, no migration). The sale page keeps its ZATCA card and XML download.
- **Phase A — correctness (2026-12-04, docs/36, mock-up `docs/mockups/zatca-phase-a.html`, migration `0076_zatca_phase_a`)**:
  - *Who gets which invoice* (`buyerKind`): a valid Saudi VAT number → standard; a customer marked abroad (`gst_type = export`) → standard **export** (InvoiceTypeCode name `0100100`); a business (entity type) with another ID (`contacts.buyer_id_scheme` / `buyer_id`: CRN, NAT, IQA, PAS, GCC, MOM, MLS, 700, SAG, OTH) but no VAT number → standard with that ID as `PartyIdentification`; anyone else → simplified. A unit set up for simplified only (`0100`) always issues simplified.
  - *Buyer national address*: `contact_addresses.building_no`, `district`, `additional_no` (→ `PlotIdentification`); the customer form shows Street / Building number / Additional number / District / City / Postal code / Unit / Country for a Saudi business. No more placeholder "0000" / "00000". A seller "additional" of 4 digits also goes to `PlotIdentification`.
  - *Pre-flight* (`zatcaPreflight` / `assertZatcaReady`, in the sale and return transaction before signing, only when a unit signs this shop): a standard (non-export) buyer needs a complete national address; any standard buyer without a VAT number needs an other ID (BR-KSA-81 — also exports, e.g. their licence as "Other ID"); an export buyer needs a non-SA country; VATEX-SA-EDU / HEA lines need the buyer's national ID (NAT); a non-SAR business needs Seller details › Rate to SAR. Failing = `AppError` code `ZATCA`, message starting "Can't make this tax invoice yet"; the POS shows `components/zatca/ZatcaFixModal` (Fill in customer details in a new tab · Bill as walk-in · Back), other screens show the message.
  - *Payment means* (`paymentMeansCode`) from the method that paid most of the bill: cash 10, card 48, bank 42, cheque 20, credit or nothing paid 30, other 1.
  - *Non-SAR*: `settings.zatca.sarRate`; the SAR `TaxTotal` is the VAT × rate.
  - *Clearance off (HTTP 303)*: fetch uses `redirect: "manual"`; a 303 from clearance reports the same XML (`Clearance-Status: 0`), status `reported`, and the bill prints its own QR.
  - *Send history* (`zatca_attempts`: every send, mode, HTTP, status, answer time, messages) and *Fix and sign again* (`zatcaResign`, Bills tab menu and side panel, rejected bills only): runs the pre-flight check, moves the rejected version to `zatca_versions` (it stays in the chain; `zatcaChainCheck` reads both), signs the same bill as the next counter with a new UUID and sends it at once. The side panel shows the history grouped by signed version. Both tables are local (sync `LOCAL_TABLES`).
  - Checked with `pnpm zatca:sandbox` (now also a standard export with an other ID, a CR-only B2B buyer with an additional number paid by card, a bill on credit, a USD bill): all accepted, no warnings. Tests `tests/zatca-phase-a.test.ts`.
- **Phase B1 — credit and debit notes without goods (2026-12-04, docs/36 D1–D2, mock-up `docs/mockups/zatca-phase-b.html`, `services/notes-post.ts`)**: on a final bill with Phase 2 on, the sale page offers
  - *Lower the price* (`priceCreditAction`, permission `sale.return.create`): a `sale_return` with `meta.priceOnly`, by item or a whole-bill amount spread over the lines by what is left of each; capped per line at its total after the bill discount and returns, less earlier price-only notes, plus debit notes (`lineValuesLeft`). The money: lower what they owe (`applyReturnCredit`), give it back now (no more than was received, needs `sale.return.refund_cash`), or keep as credit. No stock moves and `quantity_returned` is untouched.
  - *Charge more* (`debitNoteAction`, permission `sale.edit_price`): a `sale` with `sub_type = 'debit'`, `parent_id` = the bill, numbered `DBN-` (`sale_debit` series); added to what they owe or paid now. It is a sale of its own in reports and on the customer's balance; it can't be returned, noted again or merged, and it prints as "Debit Note / إشعار مدين" with the original invoice and the reason.
  - Both: a reason from a list or typed ("Other") goes in `notes` and in the XML as `InstructionNote` (BR-KSA-17); each line is quantity 1 at the change, in the VAT of the bill line it changes (`source_line_id`), so reports (quantity × price) stay right — product unit counts see one unit per note line. Signed into the chain in the same transaction and reported / cleared like the bill (381 / 383 with `BillingReference`). The bill page lists them under *Returns and credit notes* ("price lower") and *Debit notes*. Settings › ZATCA › Bills has a *Debit notes* filter and labels.
  - A money-only credit note (Settings › ledger "money return" for a customer) is refused while Phase 2 is on — it names no bill and carries no VAT; older ones (`meta.moneyOnly`) are not counted as unsigned.
  - Checked with `pnpm zatca:sandbox` (price-only credit notes and debit notes, simplified and standard): all accepted, no warnings. Tests `tests/zatca-phase-b.test.ts`.
- **Phase B2 — advance tax invoices (2026-12-04, docs/36 D3, `services/advance-post.ts`, migration `0077_zatca_advance`)**: with Phase 2 on, new money taken from a customer ahead of a bill — wallet *Add funds*, *Receive payment* beyond the open bills, a repair / rental advance, an order deposit, an online payment kept as an advance — gets an advance tax invoice: `documents.type = 'advance'`, number `ADV-`, one line "Advance payment — <note>" at the amount in the VAT picked (Add funds / Receive payment show a VAT picker; elsewhere the standard rate), signed as 386. Each payment points at it (`payments.advance_doc_id`). Not for security deposits, investors' locked money or money moved in from a return.
  - A bill that uses that money (wallet, or the order's deposit) lists a prepayment line per ADV and `PrepaidAmount`; it keeps its full VAT, PayableAmount = total − prepaid, QR tag 4 = PayableAmount. What it deducted is kept in `meta.zatcaPrepaid`; the bill page and print show "Less advance ADV-…".
  - Giving the money back (wallet *Withdraw*, refund from the ledger), cancelling the receipt voucher, cancelling an order with a deposit: a credit note (`type 'advance'`, `sub_type 'refund'`, CN- series, 381 against the ADV), never more than the ADV still holds. A payment with an ADV can't be edited.
  - VAT return: advances count in the period received (credit notes negative), less what bills deducted. Print: `/print/doc/advance/<id>` — "Tax Invoice — Advance Payment / فاتورة ضريبية - دفعة مقدمة" (simplified / standard), its credit note as a credit note; new template kind `advance_invoice`. Settings › ZATCA › Bills: *Advance invoices* filter, CSV label, "Open the bill" opens its print.
  - Tests `tests/zatca-phase-b2.test.ts`; `pnpm zatca:sandbox` (SMP-ADV, STD-ADV, after-advance bills with partial use and an exempt line, advance credit note): all accepted.
- **Phase C — certificate renewal and XML archive (2026-12-04, docs/36 L1 / L3, no migration, no new permission)**:
  - *Renew certificate* on a device row (Settings › ZATCA › Devices & setup): OTP from the Fatoora portal → new key + CSR on the server → `PATCH /production/csids`; the device keeps its counter and chain, so the next bill is ICV + 1 chained to the last. A refused OTP changes nothing. `zatcaRenew` in `services/zatca.ts`, `zatcaRenewAction` (settings.business). The expiry alert, dashboard notice and the 401 hint point here.
  - *Download XML archive (ZIP)* on the Bills tab: period, shop, device, and *What ZATCA holds* (cleared XML for B2B, ours for B2C) / *Ours as signed* / *Both*. Folder per shop, `<bill no.>_<UUID>.xml`, `index.csv`; rejected bills included and marked; at most 10,000 bills. Streamed (`lib/zip.ts`, store-only), logged as `zatca / xml_archive`. `services/zatca-archive.ts`, `/settings/zatca/archive`.
  - Tests `tests/zatca-phase-c.test.ts` (ZIP writer, renewal with a mocked ZATCA, the archive's files and index); `pnpm zatca:sandbox` now renews the production CSID (OTP 123345) and reports a bill with the new certificate on the same chain: accepted.
- **Phase D — monitoring (2026-12-04, docs/36 M1–M6, `services/zatca-watch.ts`, migration `0079_zatca_watch`, no new permission)**:
  - Hourly `zatca_watch` job emails the owner(s) once per problem (rejected bill, B2C over 12 h, B2B not cleared, not signed, device failing, certificate 30 / 7 days); told problems are kept in `zatca_notices`. Live devices only. The dashboard notice shows every red Monitor alert.
  - Monitor: "Due within 6 h", "Bills per day" chart with ZATCA's answer time, device "Last 24 h" (answered share, average answer time), "Sending queue" card; red alert when the background run has stopped (> 2 h) or jobs are stuck / given up. Bills list: "N h left / late" on waiting B2C bills.
  - Super admin › ZATCA (`/admin/zatca`): every business with a device, worst first.
  - Tests `tests/zatca-phase-d.test.ts`.
- **Send times (2026-12-05, docs/36 §7, `lib/einv/send-schedule.ts`, no migration, no new permission)**: Settings › ZATCA › Seller details › *When bills are sent to ZATCA* — straight away (default) or at up to 6 set times a day (shop time). A B2C bill's `zatca_submit` job waits for the next time, never more than 20 h after the sale; B2B is always sent at once; Send now always sends. Held bills are not "overdue" in the Monitor / hourly watch until their time has passed; the Sending queue card shows how many are held and the next time. The same setting is on Settings › UAE for the ASP (docs/37 §12.8). Tests `tests/send-schedule.test.ts`, `tests/send-schedule-db.test.ts`.
- **Checked against ZATCA's developer sandbox (2026-11-24)**: `pnpm zatca:sandbox` runs this code end to end — onboarding with OTP 123345 (the compliance certificate carries our key), the six compliance samples, bills shaped like real ones (four lines, 7 % bill discount spread over prices, VAT 15 % + exempt VATEX-SA-29 + zero-rated VATEX-SA-35, Arabic names, a credit note, an export to a buyer abroad as simplified with VATEX-SA-32), production CSID, then one reported and one cleared bill: all PASS with no warnings. Offline, the hash is also checked against an independent C14N (xml-crypto) and the Fatoora API is mocked in the DB test. ZATCA warned (BR-KSA-81) on a *standard* invoice to a buyer with no VAT number unless the buyer's other ID is given — the app makes such buyers simplified, so it does not arise. Not yet run: the simulation portal, which needs a real taxpayer's OTP. 2026-11-28: the script also sets up a second branch (Jeddah) as its own unit — own key, CSR address and chain from ICV 1 — and reports a bill on it: all PASS.

### E-invoice PDF (2026-12-15) — `lib/zatca/pdf-a3.ts`, `lib/print/html-pdf.ts`, `services/zatca-pdf.ts`
Saudi buyers ask for the tax invoice as a **PDF with the XML embedded** (it shows under the paperclip / Attachments panel). `GET /api/zatca/<document id>/pdf`, button **E-invoice PDF** on the bill's ZATCA card and Settings › ZATCA › Bills.
- **What is in it**: the A4 print (`/print/doc/<slug>/<id>?paper=a4&copies=1`, so the company's own template) and ZATCA's cleared XML for a B2B bill, our signed XML for a B2C one. File name `<seller VAT>_<date>T<time>_<invoice no.>`, read from the XML; the XML inside has the same name.
- **When**: the same rule as the printed QR (`zatcaPrintable`): B2B only once cleared, B2C once signed, never a rejected bill (`einvoiceXml`; the button follows `zatcaPdfReady`). Who: `sale.print` plus the print's own view right and branch.
- **How**: a Chromium on the machine prints the page with the user's own cookies, over its DevTools pipe (no port), scripts off, one at a time, closed after each PDF; the page may load only itself, this server's files and https pictures. Then `pdfA3WithXml` adds the attachment (`AFRelationship` Data), sRGB output intent, XMP `pdfaid` 3 / B and matching Info. If you change it, run veraPDF (`verapdf -f 3b file.pdf`).
- **Where Chromium comes from**: the VPS `deploy/vps/install-chrome.sh` (Chrome + Noto Arabic fonts, with a test under the app's own limits); a shop PC uses Edge or Chrome already on it; `PDF_CHROME` points elsewhere.

### UAE (2026-11-24) — `reports/vat.ts`, `lib/uae/pint-ae.ts`, `services/pint-ae.ts`
- **VAT 201** (`/reports/uae-vat-201`, UAE only): box 1a–1g standard-rated supplies per emirate (each bill's location State, read by `emirateOf`: "Dubai", "DXB", "Emirate of Sharjah"…; supplies from a location with no emirate show on a `1?` line), 2 tourist refunds and 7 import adjustments (not recorded — entered on EmaraTax), 3 reverse-charge imported services, 4 zero-rated, 5 exempt, 6 goods imported under reverse charge, 8 totals, 9 standard-rated expenses (purchases + expenses with VAT), 10 reverse-charge recoverable, 11 totals, 12 / 13 / 14 due, recoverable, payable. Pure builder `vat201Boxes`.
- **Reverse charge**: the AE preset (`reverseCharge: true`) seeds `VAT 5% reverse charge (imported services)` and `(imported goods)` — rate 5 on the category, no components on the rule, so the supplier's bill carries no VAT. A purchase line in one is due in box 3 / 6 at the category's rate and recovered in box 10 (counted as fully recoverable). A sale in a reverse-charge category (domestic reverse charge) goes to its emirate's box with no VAT. Since 1 Jan 2026 (VATP046) the self-invoice for reverse charge is no longer required; the supplier's invoice and import papers are still kept.
- **E-invoicing (Ministerial Decision 244/2025)**: PINT AE (Peppol UBL) through an Accredited Service Provider; pilot from 1 Jul 2026; revenue ≥ AED 50M appoint an ASP by 30 Oct 2026 (extended from 31 Jul by the May 2026 amendment) and go live 1 Jan 2027; the rest appoint by 31 Mar 2027 and go live 1 Jul 2027; government entities 1 Oct 2027. B2C is out of scope. The sale page of a final bill to a business customer offers the **PINT AE XML** of the bill and its credit notes (`/api/pint-ae/[id]`): TIN (first 10 digits of the TRN) as the Peppol endpoint, scheme 0235; ProfileExecutionID's 8 flags; categories S / Z / E / O / AE; for a non-AED bill the AED VAT and the `aedtotal-incl-vat` reference. **Totals (2026-12-23)** follow ZATCA's fitting (`zatca/fit.ts`): shipping and other charges are document charges in the main supply's category, round-off is the rounding amount, so the file ends at the bill's total. `pintAeProblems` lists what a provider would refuse; such a bill gets status `fix` and is never sent (docs/37 §3). Margin scheme: lines are category N at the full price with no VAT shown. The CustomizationID / ProfileID (`PINT_AE_CUSTOMIZATION`, `PINT_AE_PROFILE`) must be confirmed with the ASP, and the bill goes to the ASP through the connector below (§UAE ASP connector); with no ASP set up the file is handed over.

Tests: `tests/tax-system.test.ts` (defaults, words, report gating, ZATCA sample QR, ESC/POS QR bytes, VAT boxes), `tests/vat-db.test.ts` (Saudi business end to end), `tests/countries.test.ts` (a new UAE business starts on VAT 5 % / TRN), `tests/zatca-p2.test.ts` (CSR, certificate, hash vs independent C14N, SignedProperties, QR, amounts), `tests/zatca-fit.test.ts` (inclusive totals fit, charges, round-off, BaseQuantity, cleared QR, B2B awaiting text), `tests/zatca-monitor.test.ts` (figures, device health, alerts, messages, every Bills tab, details, chain check, unsigned bills), `tests/zatca-branches.test.ts` (per shop: own unit and chain, own address, a device's own company details, business-wide fallback, re-onboarding one shop, expiring certificates), `tests/zatca-db.test.ts` (signing chain over saved bills, receipt QR, cancel blocked, credit note, report / clear / retry with fetch mocked, Phase 2 off), `tests/uae-vat.test.ts` (emirates, VAT 201 boxes, PINT AE, country gating), `tests/uae-vat-db.test.ts` (AE preset, reverse-charge purchase, VAT 201 over saved bills, report hidden outside the UAE, PINT AE of a B2B bill).

### India e-invoice and e-way bill (2026-11-24) — `lib/gst/einvoice.ts`, `lib/gst/ewaybill.ts`, `services/einvoice.ts`
India only (`taxWords(b).india`); every entry point refuses another country. Settings › **GST e-invoice & e-way bill** (`/settings/einvoice`, tile shown for IN) stores `settings.einvoice`: on/off, turnover band (₹10 crore+ → the IRP's 30-day limit; ₹500 crore+ → B2C QR), mode portal / API (API credentials sealed; sending is switched on only after a sandbox test), e-way bill on, limit (₹50,000 by default), usual transport and transporter. It also lists each shop's seller-address problems (address, city, 6-digit PIN, the GSTIN's state) and the last 30 days' bills without an IRN, with a **bulk JSON** for the portal.
- **Which bills:** a final sale or sale return to a contact with a valid GSTIN (B2B, SEZ, deemed export) or an export contact; walk-in and unregistered buyers never get an e-invoice (they may get an e-way bill). Supply type from `contacts.gst_type` (`supplyTypeOf`).
- **The document:** INV-01 v1.1 (`einvoiceJson`). Lines carry the bill discount (taxable = gross × the bill's tax factor), tax from `tax_breakup` (CGST / SGST / IGST / cess); `GstRt` is the combined rate; state codes are two digits; numbers upper-cased; `Discount = TotAmt − AssAmt` after rounding so the IRP's exact check holds; shipping etc. is `OthChrg`, the stored round-off `RndOffAmt`. Credit notes carry `RefDtls.PrecDocDtls`; exports go with buyer `URP`, state / POS 96, PIN 999999. `einvoiceProblems` checks what the IRP rejects (number rule, GSTINs, PINs, HSN 4/6/8 with services 99xx, CGST = SGST within the state, IGST across states / exports / SEZ, ±₹1 totals, the 30-day limit).
- **Portal flow (the sale page's GST e-invoice card, permission `sale.einvoice`):** *JSON* downloads the bill as the portal's bulk-upload file (a plain array); after the upload, *Enter IRN* saves IRN, Ack no and Ack date (and the signed QR if the user has it) into `documents.meta.einvoice` (synced with the bill). The print shows IRN / Ack / e-way bill and, when there is a signed QR, prints it. *Cancel IRN* only within 24 hours and with no active e-way bill.
- **A bill with an IRN is locked:** `assertNotWithZatca` also refuses edit / cancel of a bill or credit note whose IRN is live.
- **E-way bill:** *Transport* (mode, distance, vehicle, transporter, LR / RR, export port PIN) is kept in `meta.einvoice.transport`; *JSON* gives "Generate EWB by IRN" when the bill has an IRN, else the EWB portal's bulk file (version 1.1.1026, renamed fields); *Enter EWB no* stores the number (string — 14 digits from 2027), its date and validity (a day per 200 km, ending 23:59 India time, rule 138(10)). `consignmentValue` counts tax and leaves out exempt lines for the limit.
- **Not yet:** sending through the NIC / GSP API (auth with RSA + AES session key, generate / cancel IRN, EWB by IRN), which needs the business's sandbox credentials and whitelisted IPs or a GSP; reading the portal's result Excel automatically.
- Tests: `tests/einvoice.test.ts` (NIC's worked examples, problems, e-way bill files), `tests/einvoice-db.test.ts` (saved bills → JSON, IRN back, lock, e-way bill).

### UAE settings (2026-11-24) — `lib/uae/settings.ts`, `/settings/uae`
UAE only. `settings.uae`: revenue band (AED 50M+, below, government) with the e-invoicing dates of Ministerial Decision 244/2025 (ASP by 30 Oct 2026 / live 1 Jan 2027 for 50M+; ASP by 31 Mar 2027 / live 1 Jul 2027 below; government 1 Oct 2027), free zone and profit margin scheme (both flags go into the PINT AE file), the business ID on e-invoices (trade licence, Emirates ID, passport or Cabinet decision, with who issued it), the rate to AED when the business bills in another currency, the ASP's name; the page checks the TRN and lists each shop's emirate for VAT 201.

### UAE ASP connector (2026-11-24) — `lib/uae/asp.ts`, `lib/uae/asp-providers.ts`, `services/asp.ts`

> **2026-12-04:** Super admin can now choose each UAE company's provider (docs/37 §12): Quikpair's provider (one of
> our accounts) or its own provider (keys by us or by the company), from a provider list kept as data. That choice wins
> over the set-up below, which stays for companies with no choice yet. See docs/37 §12.4. A-Cube and Qvalia now have
> built-in adapters (sign-in only, no form set-up) with a "How to connect" panel — docs/37 §12.5.
The FTA takes no invoices from businesses: a UAE B2B bill goes as PINT AE XML to the business's Accredited Service Provider, which delivers it over Peppol (5-corner model) and reports it. There is no direct FTA connection to build (only accredited ASPs report). ASPs all take the same file but each has its own API, so one **configurable REST connector** (`genericConnector`) sits behind a common interface (`AspConnector`: send, status, test); an ASP that needs something else gets its own connector behind the same interface.
- **Settings › UAE VAT & e-invoicing › Your ASP** (`settings.uae.asp`): the ASP from the Ministry of Finance's list (88 providers, 24 Nov 2026, `ASP_PROVIDERS`) or "Other"; sandbox / production; API address, send path, status path (`{id}`); sign-in — API key in a named header, bearer token, basic, or OAuth 2 client credentials (token URL, scope); body — raw XML, JSON with the XML in base64, or as text in a named field (dot path); extra plain headers; where the answer keeps the id, status word and errors (dot paths) and which words mean delivered / rejected. The secret is sealed (`secretSealed`). *Test connection* signs in and calls the status path. Switching sending on refuses until nothing is missing (`aspConfigProblems`).
- `ASP_PRESETS` fills the form for an ASP once its documentation is in hand; it is empty on purpose — no endpoint is guessed.
- **Sending:** a final sale or sale return to a contact with a UAE TRN is queued in its own transaction (`queueAspTx`, from sale-post / return-post, when "send as saved" is on) as the light job `asp_send` (idempotency `asp:<id>`, 10 tries). The job builds the XML (`pintAeOfTx`), sends it and keeps the answer in `documents.meta.pintAe` {status queued / sent / delivered / rejected / error, aspId, aspStatus, errors, http}. 408 / 429 / 5xx / no answer retry; 401 / 403 and other 4xx are refusals with the ASP's reasons; a bill already sent is never sent again.
- **Sale page › UAE e-invoice:** status per bill and credit note, *Send to ASP* / *Send again*, *Check status* (status call), the XML download. A bill the ASP has (sent / delivered) can't be edited or cancelled (`assertNotWithZatca`) — a credit note corrects it.
- Not yet: a real ASP's sandbox (needs the business's contract and keys), receiving supplier invoices from the ASP.
- Tests: `tests/uae-asp.test.ts` (requests, answers, OAuth, test call), `tests/uae-asp-db.test.ts` (saved bills → job → fake ASP → status, lock, walk-in skipped).

### Migration from the current docs
- `products.tax_id` → `tax_category_id`; `document_lines.tax_id` → `tax_category_id`; `documents.tax_id` (order-level tax) → `tax_category_id` applied to (subtotal − discount) through the same engine.
- `tax_rates`/`tax_group_members` removed. UltimatePOS `tax_rates` with `is_tax_group` map to categories + rules (group members → components).

---

## Part 2 — Dynamic invoice / document templates

> **Superseded in part by [docs/33-print-templates.md](../33-print-templates.md) (2026-12-01):** built-in templates are code + a per-company settings JSON with versions, assigned per branch × document; raw Liquid/HTML templates move to an optional later phase.

### What "dynamic" means here
1. Unlimited **templates** per business; assign per **location × document type × output** (A4 sale invoice, thermal POS receipt, quotation, purchase order, credit note, KOT, production batch sheet, ledger statement, delivery note, barcode label).
2. Templates are **data**: an HTML/CSS document with placeholders and loops, editable by an admin in the app (with live preview against a real document), versioned, with "reset to built-in".
3. Built-in starter templates ship as data too (A4 GST invoice, A4 simple, A5, thermal 80 mm, thermal 58 mm, KOT, PO, quotation, credit note, statement, label 50×25).
4. Per-template **settings** (logo, show/hide blocks, labels, terms, footer, QR/UPI, number of copies, paper size) so most changes need no HTML editing.

### Engine
- **LiquidJS** (safe, sandboxed, runs on Cloudflare Workers and in the browser) — `{{ doc.no }}`, `{% for line in doc.lines %}`, filters `money`, `date`, `qty`, `upper`, `words` (amount in words), `barcode`, `qrcode`.
- Same template renders to: **HTML** (screen/print), **PDF** (Browser Rendering or client print), **ESC/POS** (thermal: a second "text mode" template using the same data, or auto-conversion of a restricted HTML subset), **email body**.
- A frozen **document snapshot** (`documents.print_snapshot jsonb`) is captured at finalise, so reprinting an old invoice shows the business name/address/GSTIN as they were then.

### Data model
```sql
create table document_templates (
  id bigint generated always as identity primary key,
  business_id bigint references businesses(id),          -- null = built-in system template
  key text not null,                                     -- 'a4_gst_invoice'
  name text not null,
  doc_type doc_type not null,                            -- sale, quotation, purchase_order, sale_return, production, kot ...
  output text not null default 'html',                   -- html | escpos
  paper text not null default 'A4',                      -- A4 | A5 | thermal_80 | thermal_58 | label_50x25
  body text not null,                                    -- Liquid template (HTML or text)
  css text,
  settings_schema jsonb not null default '[]',           -- fields the admin can toggle: [{key:'show_hsn', type:'boolean', label:...}]
  settings jsonb not null default '{}',                  -- current values
  version int not null default 1,
  parent_template_id bigint references document_templates(id),  -- built-in it was cloned from
  is_active boolean not null default true,
  created_by bigint references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create unique index document_templates_key_uq on document_templates (coalesce(business_id,0), key) where deleted_at is null;

create table template_versions (                         -- history for rollback
  id bigint generated always as identity primary key,
  template_id bigint not null references document_templates(id) on delete cascade,
  version int not null, body text not null, css text, settings jsonb, saved_by bigint, saved_at timestamptz default now()
);

create table template_assignments (                      -- which template where
  business_id bigint not null references businesses(id),
  location_id bigint references locations(id),           -- null = business default
  doc_type doc_type not null,
  output text not null,                                  -- html | escpos
  purpose text not null default 'default',               -- default | pos_receipt | email | customer_copy
  template_id bigint not null references document_templates(id),
  primary key (business_id, coalesce(location_id,0), doc_type, output, purpose)
);
-- replaces invoice_layouts in doc 03
```

### Template data contract (what placeholders exist)
`business` (name, address, gstin, logo_url, phone, email, bank details, terms) · `location` · `doc` (no, date, due_date, type labels, status, notes, custom_fields, totals: subtotal, discount, tax_summary[], shipping, other_charges[], round_off, grand_total, paid, due, amount_in_words) · `doc.lines[]` (sl, name, sku, hsn, variation, qty, unit, price, discount, taxable, taxes[], total, lot, expiry, serials, notes, modifiers) · `contact` (+ billing/shipping address, gstin, balance) · `payments[]` · `user` · `qr` (UPI intent string, e-invoice QR later) · `settings` (the template's own toggles). Every document type adds its own object (`production.outputs[]`, `kot.station`, `ledger.rows[]`).

### Admin screens (Settings → Templates)
Gallery of built-ins → **Duplicate & customise** → editor (settings form on the left, HTML/CSS editor with placeholder picker, live preview with a real recent document on the right, "Print test") → Save as new version → Assign (per location/doc type/output). Rollback to any version. Export/import a template as JSON to copy between businesses.

### Guardrails
- Liquid sandbox: no JS execution, allow-listed filters, size limit, render timeout.
- Preview renders in an iframe; CSS restricted to the print area.
- ESC/POS templates validated for width (`chars_per_line` from the printer).

### Share messages (2026-11-13)
Settings › Share messages (`settings.messages`) — the WhatsApp / SMS text of the share buttons, per kind (bill, quotation, payment receipt), stored in `businesses.settings.shareTemplates` (blank = the default). Placeholders `{customer}`, `{docNo}`, `{amount}`, `{due}`, `{paid}`, `{link}`, `{shop}`, `{date}` and `{dueLine}` (only when something is due); unknown ones are left as typed (`lib/share-templates.ts` `fillTemplate`). Used by `ShareInvoice` (bill / receipt toggle when something is paid).
