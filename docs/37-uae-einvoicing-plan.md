# UAE e-invoicing (Peppol + ASPs) — what the rules require, what the app has, and the build plan (2026-12-04)

Plan, with §12 (Super admin chooses each company's provider) **built 2026-12-04** — see §12.4. Checked against the Ministry of Finance (MoF) decisions and guidelines, the
Federal Tax Authority (FTA) pages and OpenPeppol's PINT AE specification (sources in §10, each with its date). What
exists today is in `docs/modules/tax-and-invoice-templates.md` › UAE, UAE settings, UAE ASP connector. The Saudi
counterpart is docs/36.

> "Patrol" in the request means **Peppol**: the international e-invoice delivery network (Pan-European Public
> Procurement OnLine). The UAE uses it as its delivery rail.

## 1. What the UAE requires — in plain words

**One sentence:** a business sends each B2B / government bill as a PINT AE XML file to *its* Accredited Service
Provider (ASP); the ASP checks it, delivers it over Peppol to the buyer's ASP, and both ASPs report it to the FTA. The
business never talks to the FTA and never signs anything.

### 1.1 The 5-corner model

```
 C1 Seller (our app) ──XML──▶ C2 Seller's ASP ══Peppol AS4══▶ C3 Buyer's ASP ──▶ C4 Buyer
                                   │  Tax Data Document (TDD)        │ TDD (or failure status 'F')
                                   └──────────────▶ C5 FTA ◀─────────┘
```

- **C1 → C2:** the app hands the invoice to its ASP "in an agreed format" (the ASP's API). The ASP validates it and
  turns it into PINT AE if it is not already (Guidelines v2.1 §5.1). We will send PINT AE ourselves, so what we keep is
  exactly what was sent.
- **C2 → C3:** Peppol AS4 transport between ASPs. Buyer's address is found in the buyer ASP's SMP (decentralised lookup).
- **C2 and C3 → C5:** each ASP reports a **Tax Data Document** (TDD, `urn:peppol:taxdata:ae-1`) to the FTA. If C3's
  validation fails it sends a negative **Message Level Status (MLS)** to C2 and a failure TDD to C5.
- **C5 → C2 / C3 → C1 / C4:** the FTA confirms; the ASPs pass the confirmation on to the business.
- **Timing to the FTA:** "within the timeline prescribed by the Minister" (MD 243 Art 6(6)) — **no timeline published yet**.

### 1.2 Who signs, who reports

| Question | Answer | Source |
|---|---|---|
| Does the taxpayer sign the invoice (like ZATCA's XAdES + CSID)? | **No.** No signature, no stamp, no certificate on the business's side. | Guidelines §5.3; FTA FAQ ("QR codes: Not required"; "Authentication: Peppol AS4") |
| QR code on the printed bill? | **No.** The e-invoice is XML only. | Same |
| Who secures the message? | The ASPs (Peppol AS4 signing/encryption in transit, encryption at rest). | Guidelines §5.2; MD 168/2026 |
| Who reports to the FTA? | **Both ASPs** (C2 and C3) via TDDs. The legal duty stays with seller and buyer; they meet it by appointing an ASP. | MD 243 Art 6(6)–(7) |
| Does the business use EmaraTax for invoices? | No — only once, to pick its ASP (E-INVOICING tile → "Proceed to ASP"). | FTA page; Guidelines §15.4 |

So there is **no device onboarding, no key, no hash chain, no counter** — the hard parts of ZATCA don't exist here.
The hard parts in the UAE are the data (mandatory fields, AED amounts, flags), the provider APIs, and tracking status.

### 1.3 Who and when (in force as of 2026-12-04)

| Group | Appoint ASP by | Mandatory from | Source |
|---|---|---|---|
| Pilot (invited Taxpayer Working Group) and voluntary | — | 1 Jul 2026 | MD 244 Art 3–4 |
| Revenue ≥ AED 50M | **30 Oct 2026** (was 31 Jul) | **1 Jan 2027** | MD 244 Art 5(1)(a) as amended by MD 66/2026 |
| Revenue < AED 50M | 31 Mar 2027 | 1 Jul 2027 | MD 244 Art 5(1)(b) |
| Government entities | 31 Mar 2027 | 1 Oct 2027 | MD 244 Art 5(1)(c) |

- Applies to anyone doing business in the UAE, **VAT-registered or not** (MD 243 Art 3). Revenue = gross income of the
  last accounting period. A new business must onboard before its first invoice. Voluntary adopters are not penalised
  before their date.
- The app already stores the revenue group and these dates (`lib/uae/settings.ts` — correct today).

### 1.4 Scope

- **In:** B2B, B2G, G2B, G2G. **Out:** B2C, C2B, C2C — B2C "until a Minister's decision" (MD 244 Art 5(2)): no date.
- **Excluded transactions** (MD 243 Art 4 as replaced by MD 197/2026, in force 1 Oct 2026): sovereign government
  activity; international passenger air tickets and EMDs; international air cargo with an air waybill (24 months);
  VAT-exempt / zero-rated financial services (Art 42 Exec. Regs); **transactions inside a VAT tax group for 24 months from
  1 Jan 2027** (the Guidelines call it a grace period — same effect).
- Imports under reverse charge are out of scope (Guidelines §10.5.1).
- **Important for a POS:** a bill to a *business without a TRN* and an *export* are still in scope — they go to
  predefined endpoints (§1.6), reported to the FTA only. Only consumer (walk-in) sales stay out.

### 1.5 Document types and the fields that matter

| Code | Document | When |
|---|---|---|
| 380 | Tax invoice | VAT supply |
| 381 | Tax credit note | correcting a 380 (cancel, price cut, return, error) — **invoices can't be cancelled** |
| 480 | Commercial invoice (out of scope of VAT) | supply outside VAT, or a non-registrant |
| 81 | Credit note, out of scope of VAT | correcting a 480 |
| 389 / 261 | Self-billing invoice / credit note | buyer issues; both parties VAT-registered (MD 243 Art 9) |

CustomizationID `urn:peppol:pint:billing-1@ae-1`, ProfileID `urn:peppol:bis:billing` (PINT AE 1.0.4). Self-billing has
its own PINT AE SB profile. No negative invoices — corrections are credit notes.

Fields beyond plain Peppol BIS (Mandatory Fields v1.1, 28 Oct 2026; PINT AE BIS):
- **Transaction flags** (BTAE-02, `cbc:ProfileExecutionID`, 8 digits): free zone, deemed supply, margin scheme, summary,
  continuous supply, disclosed agent, e-commerce, export.
- **Payment due date** always (= invoice date for spot payment) and **payment means code**.
- **Legal registration ID** of seller and buyer with its type (TL trade licence / EID / PAS / CD) and issuing authority.
- **Seller TRN** (IBT-031) or, if not VAT-registered, its 10-digit **TIN** (IBT-032). **Buyer TRN** (IBT-048) or **TIN** (IBT-046).
- **Country subdivision** (emirate) for seller and buyer.
- **Line VAT in AED** (BTAE-08) and **line amount payable in AED** (BTAE-10); for non-AED bills the AED tax currency,
  IBT-111 and the AED gross total (BTAE-20), at the Central Bank rate.
- **Item type** G goods / S services / B both; gross price, net price, base quantity.
- **Credit note reason code** (BTAE-03), mandatory.
- **Domestic reverse charge** (electronic devices, precious metals, crude / hydrocarbons, scrap): no VAT, reason and
  goods type, GTIN where the item has one.
- UUID per invoice — generated by the ASP. HS codes optional for now ("date to be announced"). No custom fields.

### 1.6 Peppol IDs

- A business's ID is **`0235:<TIN>`**, TIN = first 10 digits of the 15-digit TRN (Guidelines §2–3). Tax-group members
  use their own TIN; branches use the head office's. A non-registrant gets a TIN from the FTA (EmaraTax).
- **The ASP registers the ID** in its SMP after the business picks it in EmaraTax (Mandatory Fields #12; Guidelines §15.4).
  One ASP for both sending and receiving.
- **Predefined buyer endpoints** — reported to the FTA only, not routed to a buyer ASP (Guidelines §10.2.2; a PDF / paper
  copy may still be needed for the buyer):
  `0235:9900000097` deemed supply · `0235:9900000098` buyer not subject to UAE e-invoicing · `0235:9900000099` export, buyer not on Peppol.

### 1.7 Deadlines, rejections, outages

- **Issue within 14 business days** of the transaction (earlier of supply or payment) — MD 243 Art 6(5) as amended by
  MD 197/2026; VAT registrants also within the VAT Law's tax-invoice timeline. Same for credit notes.
- **Rejections are technical only** (C2, C3 or FTA). The buyer can't reject through the system. A refused invoice is
  corrected and re-sent through the ASP. *How a refused invoice is renumbered is not written down* (open question 2).
- **Outages:** the old 2-business-day duty to notify the FTA was **repealed** by MD 197/2026. Now the ASP notifies and
  "stores and forwards". The business must tell its ASP within **5 business days** when its FTA-registered data changes
  (MD 243 Art 5(3)).

### 1.8 Penalties (Cabinet Decision 173 of 2026, replaces CD 106/2025)

| Violation | Penalty |
|---|---|
| Not implementing the system (incl. no ASP appointed) | AED 5,000, then AED 5,000 per month, max AED 50,000 in 12 months |
| Not issuing / sending an e-invoice | AED 100 each, max AED 5,000 per month |
| Not issuing / sending an e-credit note | AED 100 each, max AED 5,000 per month |
| Not telling the ASP about changed registered data | AED 250 per day, max AED 5,000 per month |

### 1.9 Keeping records

Tax Procedures Law periods: 5 years (taxable persons, after the tax period; others, after the calendar year), 7 for
real estate, +4 under audit. Must be produced to the FTA on request; integrity kept. **The "stored in the UAE" rule was
removed** by MD 197/2026. Storage may be delegated to the ASP, but the duty stays with the business — so the app keeps
the XML it sent and every received XML.

## 2. What the app has today (main, 2026-12-04)

| Piece | Where | Reusable as is? |
|---|---|---|
| PINT AE XML builder (380/381, flags, S/Z/E/O/AE, AED tax total) | `lib/uae/pint-ae.ts`, `services/pint-ae.ts` | Base is right; many v1.1 mandatory fields missing (§3) |
| ASP connector: configurable REST (API key / bearer / basic / OAuth2, XML or JSON body, dot paths for id / status / errors) | `lib/uae/asp.ts` | Yes — becomes the **generic adapter** |
| `asp_send` light job (10 tries, idempotency `asp:<id>`), status in `documents.meta.pintAe` | `services/asp.ts` | Job pattern yes; status store too thin |
| Lock: a sent / delivered bill can't be edited or cancelled | `assertNotWithZatca` | Yes |
| Settings › UAE VAT & e-invoicing (revenue group + dates, free zone, margin scheme, ASP form, test connection) | `app/(app)/settings/uae` | Yes, moves into a new tab layout |
| ASP list (88 names, 24 Nov 2026) | `lib/uae/asp-providers.ts` | Out of date — MoF now lists **91**, all fully accredited |
| VAT 201 by emirate, reverse charge purchase categories | `reports/vat.ts` | Unchanged |
| ZATCA ideas: per-bill table, attempts history (Phase A), monitor tabs, problem hints, CSV, chain check | `services/zatca*.ts`, `settings/zatca` | Design reused; signing / chain not needed |
| UBL helpers `el` / `txt` / `esc` | `lib/zatca/ubl.ts` | Yes (move to `lib/ubl/xml.ts`) |
| Inclusive-total fitting (line nets, charges, round-off) | `lib/zatca/fit.ts` | Yes, for PINT AE totals too |
| Jobs queue (`enqueue` → `jobs`, VPS cron), secret-box sealing, audit log | `lib/jobs`, `lib/db/secret-box` | Yes |

Comment fixes for when the code is touched: `lib/uae/pint-ae.ts` says the ASP "signs" it — it doesn't sign in our sense;
it validates, transports and reports.

## 3. Gaps — compliance (a real bill can be wrong or refused)

> **Built 2026-12-23 (U1, `lib/uae/pint-ae.ts`, `services/pint-ae.ts`):** U-C1, U-C2, U-C3, U-C5, U-C7, U-C8, U-C9,
> U-C10, U-C11, U-C12, U-C13 (check before sending; not the official Schematron) and U-C17 (the file is made again from
> today's data on every send). Differences from the table:
> - **U-C5** the AED rate is one setting (Settings › UAE), not a rate kept on each bill.
> - **U-C6** the item type is written only for stock items with an HS code. PINT AE has it 0..1, and "goods" with no HS code
>   (IBR-184) or "services" with no service code (IBR-185) is refused; leaving it out is not.
> - **U-C8** no picker: goods back = `DL8.61.1.D`, a price-only note = `DL8.61.1.C`.
> - **U-C11** and the exempt reason are read from the tax category's name ("Reverse charge - electronic devices",
>   "Exempt - residential"); the check says so when the name doesn't tell.
> - **U-C4** 480 / 81 are written when everything on the bill is exempt or out of scope. A business with **no TRN** still can't send.
>
> Still open: U-C4 (seller without a TRN), U-C14, U-C16. **Official Schematron run 2026-12-23** (`resources.zip` of 29 Jul 2026, Saxon-HE 12.5):
> all 30 of our files pass both rule sheets with no finding (19 made-up bills, 11 saved ones); so do the 30 official samples,
> and files broken on purpose are refused. It does not check an emirate's code (IBR-128 is shadowed by an earlier rule in the
> sheet) nor the UBL element order: `tests/pint-ae-rules.ts` checks the first, the order was compared with the samples.
> It is not part of `pnpm test`. Not tried yet with a provider's test system. The rule file itself (`resources.zip`, read
> 2026-12-23) settles the two unclear texts: IBR-196 applies only when delivery terms are written, IBR-187 never refuses. It
> also showed two faults, now fixed: the margin-scheme flag allows no other category anywhere on the bill (IBR-116), and an
> exempt charge needs a reason code (IBR-169). To run it: `PINT_AE_OUT=<folder> pnpm test tests/uae-pint-ae` keeps the test
> invoices as files; the zip's `*.xslt` need an XSLT 2 processor (Saxon-HE).

| # | Gap | Rule | Today | Fix |
|---|---|---|---|---|
| U-C1 | **Due date** missing on spot bills | Mandatory always (= issue date for spot) | Only if `dueDate` set | Always write DueDate |
| U-C2 | **Legal registration ID** wrong: TIN written as the trade-licence number | Seller/buyer legal ID + type (TL / EID / PAS / CD) + authority | TIN with `schemeAgencyID="TL"` | Trade licence no., type and authority on business (settings.uae) and contact |
| U-C3 | **Buyers without a TRN** are skipped | Business buyer without TRN → TIN (IBT-046) or predefined `9900000098`; export → `9900000099` | Not sent | Customer "e-invoicing type" (B2B / B2G / not registered / abroad / consumer); route accordingly |
| U-C4 | **Non-VAT seller** (business on "No tax") can't issue | 480 commercial invoice with seller TIN | Only VAT businesses | 480 / 81 when the business or the supply is outside VAT (§1.5) |
| U-C5 | **Line amounts in AED** (BTAE-08 / BTAE-10) and IBT-111 missing; AED rate defaults to 1 | All tax amounts in AED at the Central Bank rate | Only an AED tax total, rate 1 | Exchange rate stored on the bill; per-line AED amounts (same fix as ZATCA C6) |
| U-C6 | **Item type** G / S / B missing | Mandatory | — | From the product: `manage_stock=false` and not a cut item → S, else G; override per product |
| U-C7 | **Emirate** optional | Seller + buyer country subdivision mandatory | Only if location / address has a state | Required on each shop and on B2B customers; pre-flight check |
| U-C8 | **Credit note reason code** (BTAE-03) missing | Mandatory | Free text only | Reason picker on returns / credit notes (cancel, price cut, return, error…) |
| U-C9 | **Shipping / other charges, bill discount** folded into line prices | Document-level AllowanceCharge with VAT category | Discount spread by factor; charges dropped | Reuse `zatca/fit.ts` → AllowanceCharge + PayableRoundingAmount |
| U-C10 | **Payment means** always 10 | Mandatory, real code | Cash | Map from the bill's payments (same as ZATCA C7) |
| U-C11 | **Domestic reverse charge sales** lack reason / goods type / GTIN | §1.5 | Category AE only | Goods-type on the tax category; GTIN from the product barcode when it is a GTIN |
| U-C12 | **Gross / net price, base quantity** | Mandatory | Net price only | Write both (from line price before / after discount) |
| U-C13 | **No local check** before sending | Refusals come back from the ASP | — | Pre-flight in TypeScript for the rules we can test (TRN / TIN shape, emirate, due date, reason code, totals, AED) at bill save; official PINT AE Schematron run in `pnpm test` via a Node XSLT runner (not on Workers) |
| U-C14 | **14-business-day deadline** not tracked | MD 243 Art 6(5) | — | `due_by` per bill (UAE weekend Sat–Sun + public holidays table); Monitor timer |
| U-C15 | **Tax group / excluded supplies** not recognised | Intra-group excluded to 31 Dec 2028; exempt financial services excluded | Sent if buyer has TRN | "Same tax group" flag on the customer; excluded tax categories |
| U-C16 | **Changed business data** not passed to the ASP | Tell the ASP within 5 business days | — | On change of name / TRN / address / licence: adapter `updateBusiness`, else an alert with a 5-day countdown |
| U-C17 | **Refused bill** can only be "sent again" with the same file | Correct and re-send | Re-sends same XML | "Fix and send again" rebuilds from corrected data; keep each attempt (see U-M3). Renumbering: open question 2 |

## 4. Gaps — documents

| # | Document | Fix |
|---|---|---|
| U-D1 | Price-only credit note (no return) | Shared with ZATCA D2 — one "credit note (price only)" flow, both countries |
| U-D2 | Commercial invoice 480 / credit 81 | With U-C4 |
| U-D3 | Self-billing 389 / 261 (we bill ourselves for a supplier) | Later, on request — needs the supplier's agreement and its own profile |
| U-D4 | Summary / continuous-supply invoices (flags 4 / 5) | Later, on request |

## 5. Gaps — provider layer, inbound, monitoring

| # | Gap | Fix |
|---|---|---|
| U-P1 | One generic connector only; every ASP set up by hand from its API guide | **Adapter interface** (§6.2) with built-in adapters for the ASPs we choose, the generic one for the rest, and a sandbox one |
| U-P2 | Status is one word in `documents.meta.pintAe` | Two dimensions: **exchange** (sent / delivered / refused) and **FTA reporting** (pending / reported / failed); own table (§7) |
| U-P3 | No webhooks; status only on "Check status" | Public webhook route per connection (HMAC / shared secret) + a reconciliation poll job (webhooks are not always retried) |
| U-P4 | No participant lookup | Look the buyer up when a TRN is saved and before sending; "can receive e-invoices" on the customer |
| U-P5 | No registration step | "Join Peppol" step: adapter `registerBusiness` where the ASP has one; state "waiting for you to pick the ASP in EmaraTax" |
| U-I1 | **No inbound** — supplier e-invoices land at the ASP and nowhere else | Received bills: pull / webhook, store XML, match supplier by TRN and PO, "Make purchase" opens a filled purchase draft |
| U-M1 | No monitor | Monitor / Sent / Received / Provider tabs, like ZATCA (mock-up `docs/mockups/uae-einvoicing.html`) |
| U-M2 | No notifications | Refused bill, provider sign-in failing, bill near 14-day limit, data change not passed on — once per problem |
| U-M3 | No send history | Every call with time, HTTP code, answer (as ZATCA Phase A `zatca_attempts`) |
| U-M4 | No archive download | ZIP of sent + received XML for a period |
| U-M5 | No platform view | Admin page across UAE businesses: refused, failing connections, upcoming go-live dates |

## 6. Architecture

### 6.1 Flow

```
bill saved (sale / sale return, final) ──tx──▶ einvQueueTx: decide scope (§6.4) ─▶ uae_einv_documents row + job uae_einv_send
                                                     │ pre-flight problems → shown at the till, bill still saves
job uae_einv_send ─▶ buildPintAe(bill) ─▶ adapter.send() ─▶ ASP ═Peppol═▶ buyer's ASP
                                                                  │
ASP webhook ─▶ /api/uae-einv/hook/[connectionId] ─▶ verify ─▶ job uae_einv_event ─▶ update exchange / reporting status
job uae_einv_poll (VPS cron, every 15 min per active connection) ─▶ adapter.status() for unsettled bills + adapter.pullInbound()
```

All writes through `src/lib/services/uae-einvoice.ts` in a transaction; the send itself happens in the job, never in
the bill's transaction. Light jobs (`class: "light"`) on the VPS cron, as ZATCA.

### 6.2 Provider adapters — one interface

```ts
// src/lib/uae/providers/types.ts — pure, fetch handed in (Workers + Node), no module-level state
export type ProviderId = "acube" | "qvalia" | "flick" | "generic" | "sandbox";
export type Capabilities = { input: "ubl" | "json"; webhooks: boolean; inbound: boolean; lookup: boolean; register: boolean; ftaStatus: boolean };
export interface UaeProvider {
  id: ProviderId; caps: Capabilities;
  test(): Promise<{ ok: boolean; message: string }>;
  registerBusiness(b: { tin: string; trn: string | null; name: string; legalId: LegalId }): Promise<{ state: "registered" | "pending_emaratax" | "manual"; participantId: string; message?: string }>;
  updateBusiness?(b: BusinessData): Promise<Outcome>;
  lookup(participantId: string): Promise<{ found: boolean; canReceive: Array<"invoice" | "credit"> } | null>;   // null = not offered
  send(d: { xml: string; kind: DocKind; docNo: string; receiver: string; idempotencyKey: string }): Promise<SendOutcome>;
  status(ref: string): Promise<StatusOutcome>;                     // { exchange, reporting, errors, raw }
  pullInbound(since: Date): Promise<InboundDoc[]>;                  // [] when caps.inbound is false
  ackInbound?(ref: string): Promise<void>;
  parseWebhook(req: { headers: Headers; body: string }, secret: string): Promise<ProviderEvent[]>;
};
export type SendOutcome = { state: "accepted" | "refused" | "retry"; ref: string | null; http: number; errors: Msg[] };
export type StatusOutcome = { exchange: "sent" | "delivered" | "refused" | "unknown"; reporting: "pending" | "reported" | "failed" | "unknown"; errors: Msg[]; http: number };
```

- `providers/generic.ts` = today's `genericConnector`, wrapped (send / status / test; others "not offered").
- `providers/sandbox.ts` = no network: accepts, delivers after a minute, reports after two, refuses a bill whose buyer
  TRN ends in `0000` — for demos, tests and the "Send test" step.
- Tokens that live longer than a request (A-Cube's 24 h JWT, OAuth tokens) are kept **sealed in the connection row with
  their expiry**, never cached at module scope (Workers rule).
- Every adapter has a contract test file with recorded answers (`tests/uae-provider-<id>.test.ts`) and a sandbox script
  (`pnpm uae:sandbox <id>`) like `pnpm zatca:sandbox`.

### 6.3 Which providers (research 2026-12-04, all on the MoF list of 91)

| Provider (MoF #) | API | Takes our PINT AE XML | Status | Inbound | Register / lookup | Sandbox | Price (public) | Many businesses under one account |
|---|---|---|---|---|---|---|---|---|
| **A-Cube** (#61) | REST, JWT login (24 h) | **Yes** — XSD + Schematron checked on `POST /invoices` | Webhooks: delivered / failed / refused (MLS). No FTA-reported event (TDD downloadable) | Yes (webhook) | `POST /legal-entities` with TIN, then EmaraTax pick; no lookup endpoint seen | **Free, self-serve** | Not public | Yes, many legal entities; partner terms not public |
| **Qvalia** (#62) | REST, API key / JWT, idempotency key | **Yes** (UBL or JSON) | Signed webhooks (not retried) + MLR / invoice responses | Yes | **Lookup endpoint**; Partner API creates customers and registers IDs (0235 not confirmed) | With paid plan (from €39 / mo) | **Yes**: €39–899 / mo by volume | **Yes**: Partner API, white-label |
| **Flick Network** (#29, Dubai) | REST v3, auth-key header, idempotency | **Yes** (raw UBL) | `exchange_status` **and** `reporting_status` on the document | Yes | Participant + lookup in Peppol docs (UAE not confirmed) | `sb-ae-api…`, sign-up unclear | Subscription by volume | Not documented |
| Complyance (#16) | REST + SDKs, API key | JSON / XML / Excel mapped to their schema | Webhooks (thin docs) | Not documented | `createCompany` (TIN) | Via contact form | Credits; $125–249 / mo | Partner platform |
| Avalara (#5) | REST, JWT, webhook subscriptions | Not confirmed | Status + webhooks | Yes | Trading-partner API | Sales-led | Not public | Partner API, enterprise |
| Pagero (#60) | OAuth **authorization code** per customer, polling | Prefers own format | Polling only | Yes (poll) | By agreement | Set up by Pagero | Not public | Yes |
| ClearTax (#21) | No public UAE API docs | — | — | — | — | Onboarding only | Not public | — |

Not on the MoF list (so not usable as UAE ASPs): Storecove, Sovos, Vertex, B2Brouter, Basware, Tradeshift.

**Recommendation (revised after the survey of all 91, §6.6): first make the generic connector stronger (config-only
for most API providers), then built-in adapters for A-Cube, Wafeq and Qvalia; Flick and DocFlow next.**
- **A-Cube** takes the exact XML we build, answers with Schematron errors at once, has inbound and outbound webhooks and a
  free self-serve sandbox — we can build and test before any customer signs.
- **Wafeq** (#86, found in the full survey — note it is also an accounting app, a competitor, §6.7): public docs, API key, webhooks, a validate call, idempotency, receiving,
  self-serve sandbox keys and a *grant per taxpayer* model made for software serving many businesses. Takes its own JSON,
  so it needs a mapping from our bill — real code, but the best SaaS fit after A-Cube.
- **Qvalia** gives the multi-tenant partner model (create a customer, register its ID, look up buyers) and public
  prices — the best fit if we want to *resell* e-invoicing inside our plans rather than ask each shop to sign its own ASP
  contract (open question 5).
- **Flick** reports Peppol and FTA status separately (fits our two-dimension status) and is in Dubai; **DocFlow** (#14)
  takes raw UBL at a public endpoint. Both fit the stronger generic connector; built-in adapters when a customer uses them.
- Pagero (consent flow per customer, polling only) and ClearTax (no public API) stay on the generic adapter unless a
  customer brings them.

### 6.4 Which bills go (scope rule, one function `einvScope(bill, customer, business)`)

| Bill | Goes as | Receiver |
|---|---|---|
| Walk-in / default customer, or customer type "consumer" | not sent (B2C out of scope) | — |
| Customer with TRN, type B2B / B2G | 380 / 381 | `0235:<buyer TIN>` |
| Business customer without TRN (has TIN) | 380 / 381 (or 480 / 81 if outside VAT) | `0235:<TIN>` |
| Business customer without TRN or TIN | 380 / 381 | `0235:9900000098` |
| Export (customer type "abroad") | 380 / 381, export flag | buyer's Peppol ID if any, else `0235:9900000099` |
| Same VAT tax group (to 31 Dec 2028) / excluded supply | not sent, marked "excluded" | — |
| Business not VAT-registered (tax system "No tax") | 480 / 81 with seller TIN | as above |
| Before the business's mandatory date | sent only if "send voluntarily" is on | — |

### 6.5 Inbound (received bills)

`pullInbound` / webhook → store XML in `uae_einv_inbound` → parse PINT AE (party TRN, lines, totals, due date) → match
supplier by TRN → match open purchase order by supplier and items → **Make purchase** opens the purchase editor
pre-filled (nothing is booked or stocked until a person saves it — stock only through `receiveStock`). Unknown supplier →
offer "Add supplier" from the invoice's party. Lines map to products by the supplier item code remembered from the last
match. No automatic booking in the first version.

### 6.6 All 91 accredited providers — are they the same, and can they be connected from Settings?

Survey of the whole MoF list (91, page dated 03/12/2026), 2026-12-04: 1–2 searches per provider, vendor pages and
directories — **not** confirmed with the providers. "Unknown" means nothing public was found, not that it doesn't exist.

**Are they all alike?** Between each other, yes: every ASP speaks Peppol AS4 and PINT AE to every other ASP and reports
TDDs to the FTA. **Towards us, no**: each has its own API. They differ on five things:

| What differs | Range seen |
|---|---|
| What they take from us | our PINT AE XML as is (A-Cube, DocFlow, Qvalia, Flick, Azdan) · their own JSON that they turn into PINT AE (Wafeq, Complyance, Fonoa, Ravera, Orchida, Avalara) · their own UBL flavour (Pagero) · file upload / portal only |
| How we sign in | API key in a header (most) · login call → short-lived token (A-Cube 24 h JWT, DocFlow JWT + refresh) · OAuth client credentials · OAuth consent by each customer (Pagero) |
| How we learn the result | webhooks (A-Cube, Qvalia — not retried, Wafeq, Azdan — signed, Fonoa, Avalara) · polling only (Pagero, Orchida, DocFlow until recently) · FTA status as its own field (Flick) or not at all (A-Cube) |
| Receiving supplier bills | API / webhook (A-Cube, Qvalia, Wafeq, Flick, Pagero, Ravera, ecosio) · not documented for most |
| Registering the business on Peppol | API call (A-Cube legal entities, Qvalia partner API, Complyance `createCompany`) · done by hand at onboarding (most). Always after the business picks the ASP in EmaraTax |

**The 91, by how they can be connected:**

| Group | Providers (MoF #) | Can our app connect? |
|---|---|---|
| **A. Public developer API — 15** | A-Cube (61), DocFlow / Cloud Consulting (14), Qvalia (62), Flick (29), Azdan (6), Wafeq (86), Complyance (16), Fonoa (31), Ravera (63), ecosio (25), Avalara (5), Pagero (60), Orchida (57), Namiri / DigiTax (54), Cygnet (18, docs after sign-up) | **Yes.** Raw-UBL + API-key ones by Settings alone (today's generic form); login-token ones after the generic upgrade below; own-JSON ones need an adapter |
| **B. API exists, documentation only after a contract — about 14** | ClearTax / Defmacro (21), Comarch (15), EDICOM (26), Covoro (17), Casim (11, runs on Tickstar), Taxilla (74), Fyient (32), Marmin (49), Taxlabs (76), BBIT Accqrate (8), HLB HAMT EVATRA (37), Microvista (52), Osmena / Aiverix (56), InvoiceQ (43) | **Probably.** Once the customer has the docs, try the generic form; an adapter if their format is their own JSON |
| **C. ASP for their own software only — about 14** | SAP (66), Zoho (91), Tally (73), Azentio (7), Focus Softnet (30), PACT (59), New Age (55), KPI / Vantheon (46), Fincore / Chaturvedi (12), RTC Novatech (65, SAP add-on), Spendconsole (70), Tax Star (75, Xero / QBO / Odoo / Zoho connectors), Techventures (77) and Web Masters (87) (Dynamics partners) | **No** — they serve users of their own ERP. A shop that picked one of these can't send from our app (one ASP per business for sending and receiving) |
| **D. Consultancies / resellers, usually on someone else's platform — about 31** | Deloitte (22), EY (28), BDO (9), Moore (53), UHY (79), Mac & Ross (48), KGRN (45, on Taxilla), Elite (27, on Complyance), Dariba (19, on RTC), Oxinus (58, EsalTech), KASA (44), GSS (36), Gaambit (34), Resilience (64), SNB (69), VATit (82), Abcore (1), Advintek (2), Bee Aura (10), Citytech (13), Dofort (23), Infinite IT (39), Information Dynamics (41), InvoiceNow (42), Skill Quotient (68), SunTec Xelerate (71), Suntech (72), TronStride (78), Veutel (83), Webtel (88), Zennovate (90) | **Case by case.** Ask which platform is behind them — if it is one we support (e.g. Elite → Complyance, KGRN → Taxilla), that adapter works with their keys; otherwise group B |
| **E. Nothing public found — about 17** | AWS (3, likely its own billing), Ardentax (4), Data Hub Moro (20), DP World (24), Global Experts (35), Hamwi / Fatorly (38), Infocus (40), LightIdea (47), MARS (50), McBitss (51), Samsotech (67), Unified SSK (80), UTC (81), Victorian Fin (84), Vostok (85), Young Global (89) | **Unknown** — treat as group B if a customer brings one |

(Group sizes are approximate; the survey is light.)

**What works from Settings without code, today and after one upgrade:**

| | Today's generic form | After the generic upgrade (part of U2) | Needs a built-in adapter (code) |
|---|---|---|---|
| Sign-in | API key, bearer, basic, OAuth client credentials | + **login call → token** (JSON body, token path, expiry; token kept sealed with its expiry) | OAuth consent per customer (Pagero) |
| What we send | raw XML; XML or base64 inside one JSON field | + **JSON template** with placeholders (`{{xml}}`, `{{xml_base64}}`, `{{docNo}}`, `{{receiver}}`, `{{tin}}`, `{{kind}}`) + idempotency header | the provider's own invoice JSON (Wafeq, Complyance, Fonoa, Ravera, Orchida) — a mapping per provider |
| Result | status word by dot path, poll by "Check status" | + separate **FTA-reported** field / words, automatic polling | webhooks (signature checks differ per provider) |
| Receiving | — | + simple **inbox polling** (list path, document XML path) | webhook inbound, acknowledging |
| Peppol registration, buyer lookup | — | — | per provider (A-Cube, Qvalia, Complyance APIs) |

So: **most group-A providers that take our XML can be connected by the business owner (or our support) from Settings,
for sending and status, with no code**. Wafeq-type providers (their own JSON), notifications by webhook, receiving and
registration need code — one adapter file per provider, behind the interface in §6.2. A provider in group C can't be
used with our app at all, which customers must know **before** they pick their ASP in EmaraTax.

**What to tell UAE customers now (before 31 Mar 2027):** pick an ASP that offers an API for third-party software — ideally
one we have built in — because the ASP you pick in EmaraTax is the one our app must talk to, for both sending and
receiving. Settings › UAE e-invoicing will show "Built in", "Works with setup" and "Not supported" next to each name.

### 6.7 Pricing (2026-12-04)

**Rule that applies to every ASP:** each must give every business **100 free e-invoice exchange and reporting services a
year**, counted from the signing of its agreement (MD 168/2026, accreditation conditions — read in the decision's text).
A small shop with under ~8 B2B bills a month may pay nothing to its ASP.

Most big ASPs publish **no UAE prices** (A-Cube, Flick, DocFlow, Azdan, Avalara, Pagero, ClearTax, Cygnet, Taxilla,
EDICOM, Comarch, Fonoa, Tax Star, Casim: quote only). Public numbers found:

| Provider | Model | Public prices | Receiving charged? |
|---|---|---|---|
| Qvalia | Monthly plan by messages | €9 / 25 · €39 / 100 · €99 / 1,000 · €299 / 5,000 · €499 / 12,000 · €899 / 30,000; extra €0.5–1. Small / Medium plans **don't receive e-invoices**. **Partner (software vendor) model:** e.g. €50 / month + €0.06 per message | Partner model: yes, sent and received alike |
| Complyance | Credits (10 = $1), success-only, no setup fee | Free trial; Starter $125 / mo; Pro $249 / mo; ≈ $1.10 per B2B invoice at list (UAE rate not confirmed) | Not stated |
| Wafeq | Inside its accounting plans | AED 57–200 / month (yearly); "no per-invoice charge" (7 Oct 2026) | No |
| Ravera | Not public | "No API fees, no onboarding fees" | Not stated |
| Flick | Subscription by volume + optional onboarding / integration fee | Not public | Not stated |
| Avalara | Per transaction, quote | "No activation fees" | Not stated |
| Zoho Books, Xero, TallyPrime | Inside their own software (Zoho Books from AED 60 / month) | E-invoicing included / no per-invoice fee claimed | — (only usable from their own software, §6.6 group C) |

Market ranges (vendor marketing, not official): **AED 0.15–2 per invoice** for SMBs, or AED 250–1,000 / month for about
500 invoices; enterprise-oriented ASPs charge **setup fees** (AED 5,500–38,000 quoted for SMEs, far more for big ERPs).
API-first ASPs mostly advertise no setup fee. What moves the price: volume, number of companies, ERP integration work,
archive storage, support level, and whether received bills are counted.

What it means for us:
- The ASP fee is paid by the business to its ASP **unless we resell** (open question 5). Reselling through a partner
  plan (Qvalia's €0.06 per message is the only published one) lets us include e-invoicing in our own plans; ask A-Cube,
  Wafeq and Flick for partner prices in U0.
- **Wafeq is itself an accounting app** — a competitor. Its free e-invoicing is bundled with its accounting plan, so a
  shop using our app would pay for a Wafeq plan just to send. Fine as one adapter for customers who choose it, but not
  the one to recommend.
- Because of the 100-free rule and accounting apps bundling it, small shops will expect e-invoicing to cost little or
  nothing — price our UAE plans accordingly.

Pricing sources (accessed 2026-12-04): https://qvalia.com/pricing · https://qvalia.com/help/pricing-model-for-peppol-partners/ ·
https://www.complyance.io/pricing · https://www.wafeq.com/en-ae/pricing ·
https://www.wafeq.com/en-ae/press-releases/business-regulations-brief/wafeq-uae-e-invoicing-included-at-no-extra-cost ·
https://ravera.ae · https://www.flick.network/en-ae/uae-einvoicing-asp-selection-guide ·
https://www.avalara.com/us/en/products/e-invoicing/pricing.html · https://www.zoho.com/ae/books/pricing ·
https://trustbill.ae/en/blog/uae-e-invoicing-cost-pricing-guide (market ranges, vendor blog) · MD 168/2026 (§10).

## 7. Data model (all tenant tables carry `business_id`; numbers `numeric(18,4)`)

New schema file `src/lib/db/schema/uae-einvoice.ts`:

| Table | Purpose / key columns |
|---|---|
| *(connections)* | **Moved to the control database — see §12.2** (`einv_providers`, `einv_accounts`, `einv_assignments`). The business database keeps only the bills, events and received bills below, and refers to the account by id (no foreign key across databases). |
| `uae_einv_documents` | One per sent bill / credit note (PK `document_id`): `account_id` (control DB), `doc_code` (380 / 381 / 480 / 81), `receiver`, `flags`, `xml`, `xml_sha256`, `provider_ref`, `provider_uuid`, `exchange_status` (queued / sent / delivered / refused / excluded), `reporting_status` (pending / reported / failed / unknown), `errors` jsonb, `attempts`, `due_by`, `sent_at`, `delivered_at`, `reported_at`. Indexes on (business_id, exchange_status), (business_id, due_by). |
| `uae_einv_events` | History of every call / webhook: `document_id` or `inbound_id`, `kind` (send / status / webhook / register / lookup), `http`, `ms`, `summary`, `payload` (trimmed), `at`. Pruned after the retention period of its document. |
| `uae_einv_inbound` | Received bills: `account_id`, `provider_ref` (unique per account), `sender_id`, `supplier_contact_id`, `doc_code`, `doc_no`, `issue_date`, `due_date`, `currency`, `total`, `tax`, `xml`, `status` (new / booked / disputed / ignored), `purchase_document_id`, `received_at`. |
| `uae_einv_participants` | Lookup cache: (`business_id`, `participant_id`) unique, `found`, `can_receive`, `checked_at` (re-check after 7 days, or on send failure). |

Columns / settings on existing tables:
- `contacts`: `einv_type` (b2b / b2g / unregistered / abroad / consumer / tax_group), `tin` (override; default = TRN's
  first 10 digits), `legal_id_type`, `legal_id`, `legal_authority`.
- `products`: `item_type` (null = derive G / S, §3 U-C6).
- `documents`: `fx_rate_aed` (or a generic `fx_rate` shared with ZATCA C6), `credit_reason_code`.
- `businesses.settings.uae`: add `tin` (override), `legalIdType`, `legalId`, `legalAuthority`, `taxGroup`,
  `sendVoluntarily`, `pollMinutes`. The current `settings.uae.asp` moves into an `einv_accounts` row (owner = business) with an `einv_assignments` row in "own provider" mode
  (one-time migration), and `documents.meta.pintAe` is copied into `uae_einv_documents`.
- Permissions (register in `src/lib/auth/permissions.ts`, seed): `uae_einvoice.view`, `uae_einvoice.send`
  (send / send again), `uae_einvoice.inbound` (received bills → purchase), `uae_einvoice.setup` (provider, credentials).
- Desktop offline (docs/18): these tables are server-only, not synced; a bill made offline is queued when it syncs.

## 8. Settings and screens (mock-up first: `docs/mockups/uae-einvoicing.html`, proposal only)

**Settings › UAE e-invoicing** (UAE businesses only), four tabs like ZATCA:
1. **Monitor** — what needs attention (refused, buyers not on Peppol, near the 14-day limit, data change to pass on),
   go-live date for the business's group, tiles (B2B / B2G bills, delivered, reported to FTA, waiting, refused, shop
   sales not needing e-invoices, received), connection health, common problems with plain hints.
2. **Sent bills** — filters and chips by status, side panel with a timeline (file made → sent → delivered → reported),
   provider's message, *what to do*, Send again / History / XML. CSV and XML ZIP.
3. **Received bills** — supplier e-invoices, match to supplier and PO, *Make purchase*, Dispute.
4. **Provider & setup** — five steps: TRN / TIN / legal ID and group → choose provider (built-in cards + "Other"
   from the Ministry's list → generic form) → connect (credentials, sealed) → join Peppol (registration state, EmaraTax
   reminder) → send a test bill.

**Customer form** — TRN plus an "e-invoicing" box: customer type, "can receive e-invoices" from the lookup.
**Sale page** — today's UAE e-invoice card shows both statuses and the timeline.
**POS** — no new words for staff: a B2B bill shows only a small "e-invoice sent" / "will be sent" line on the bill
summary; problems go to the manager's Monitor, not the till (except a missing customer TRN/emirate, asked at Bill).

Words on staff screens stay plain: "Send", "Bill", "Send again". "Peppol", "ASP" and "PINT AE" appear only on the
Settings screens, with a one-line explanation.

## 9. Build phases

| Phase | What | Done when |
|---|---|---|
| **U0 — accounts, no code** | Sign up to the A-Cube sandbox (free) and ask Qvalia and Flick for sandbox / partner terms; answer the open questions (§11) | Sandbox keys in hand; decision on reselling vs. each shop's own contract |
| **U1 — a correct file** (built 2026-12-23, see §3; official Schematron passed; provider's test system still to try) | U-C1…C13 and U-C15 in the builder; contact / product / document fields; pre-flight at bill save; Schematron in `pnpm test`; `sandbox` adapter | Our XML for every sample bill (discount, charges, exempt + zero-rated, export, non-AED, reverse charge, credit note with reason) passes PINT AE 1.0.4 Schematron |
| **U2 — provider layer + A-Cube + super admin** | Adapter interface; control-DB providers / accounts / assignments and the super-admin screens (§12); generic connector moved behind it **and upgraded** (login → token, JSON template body, idempotency header, FTA-status field, automatic polling, simple inbox polling — §6.6); provider list with "Built in / Works with setup / Not supported"; `uae_einv_*` tables + migration from `settings.uae.asp` / `meta.pintAe`, `uae_einv_send` / `_poll` jobs, webhook route, A-Cube adapter, Provider & setup + Sent bills tabs | `pnpm uae:sandbox acube` sends invoice + credit note, gets delivered status by webhook and poll; a raw-UBL provider (e.g. DocFlow / Flick sandbox) works from Settings alone |
| **U3 — Wafeq + Qvalia, lookup, registration** | Wafeq adapter (JSON mapping, grants), Qvalia adapter (partner API), participant lookup on customers, registration step, data-change notice (U-C16), 14-day deadline (U-C14) | Two built-in providers; customer form shows "can receive" |
| **U4 — received bills** | Inbound pull / webhook, parser, supplier + PO matching, Make purchase | A sandbox inbound invoice becomes a purchase draft |
| **U5 — monitoring** | Monitor tab, notifications, history, archive ZIP, admin platform view, Flick / DocFlow adapters when customers use them | Same coverage as the ZATCA monitor (docs/36 §5) |
| Later | Self-billing, summary / continuous-supply flags, price-only credit note shared with ZATCA, B2C when the Minister decides | On request / when the rule changes |

Timing: a customer with revenue ≥ AED 50M must be live on **1 Jan 2027** — U1 + U2 (A-Cube or generic) are needed
before then for such a customer; most POS customers are in the < AED 50M group (1 Jul 2027), which leaves time for
U3–U5. Each screen gets its mock-up approved before UI code, and `docs/17-implementation-status.md` is updated per phase.

## 12. Super admin: provider chosen per company — Quikpair's or its own, UAE only (asked 2026-12-04)

Placed here, before the sources, so it reads with §6–9. Mock-up: `docs/mockups/super-admin-einvoicing.html`
(proposal only). It follows the patterns already used for WhatsApp (docs/31 §B2–B3, B8: credentials in the control DB,
chats in the business DB, one driver interface) and Storage (docs/31 §A2: platform row, business row, "locked by admin").

### 12.1 What it does — built like "Where the data lives"

The choice works exactly like the database choice (`NewBusinessForm` step "Where the data lives": its own cloud
database / this server's main database / offline; then the business's **Data** tab shows and changes it):

| Where the data lives (today) | Where e-invoices go (new) |
|---|---|
| This server's main database | **Quikpair's provider** — sent through one of our provider accounts |
| Its own cloud database | **Its own provider** — the company's own contract with any accredited provider |
| Offline only | **Not yet** — no e-invoicing for now; can be set any time |

**UAE only.** The wizard step, the business tab, the company's Settings page and the provider fields appear only when
the business's country is the United Arab Emirates (`taxWords(b).uae`, the same gate as VAT 201 and PINT AE). Other
countries see nothing new. Super admin › E-invoicing lists only UAE businesses.

- **New business wizard** — step **6 · E-invoicing (UAE)** after "Where the data lives", shown only when step 1's country
  is the UAE: the three cards, our account (for Quikpair's provider), revenue group, billing. Creating the business then
  adds it at the provider and registers its Peppol ID where the provider allows it.
- **Super admin › Business › E-invoicing (UAE) tab** (next to Data and Storage & backup, UAE only): shows the current
  choice and changes it:
  - **Quikpair's provider** — we pick the account; the app creates the company at the provider (sub-account / legal
    entity) and registers its Peppol ID where possible. The company sees "Provided by Quikpair", its Monitor, Sent and
    Received bills — and nothing to set up except choosing that provider in EmaraTax.
  - **Its own provider** — the company's own contract with any provider from the list of 91. The keys are entered
    either by us on the tab or by the company in its Settings (we choose which). Its bills still go through our app.
  - **Not yet** — no e-invoicing.
- **Lock** (as Storage's `locked_by_admin`): when on, the company can't change the provider; when off, a company in
  "its own provider" can switch providers itself, and one on Quikpair's provider can ask to move to its own.
- **Super admin › E-invoicing** (new menu entry), three tabs:
  - **Companies** — every UAE company: group and go-live date, mode, provider, Peppol ID and registration, status,
    sent / received this month, billing; filters for problems and "go-live within 60 days".
  - **Our provider accounts** — our own contracts: provider, test / live, sealed keys, partner ID, the notification
    (webhook) address to give the provider, monthly allowance and warning level, companies on it, usage.
  - **Provider list** — the **dynamic catalogue** of all 91 providers: support level (built in / works with setup /
    not supported / not checked / test), connection type, and for "works with setup" the full generic set-up (addresses,
    sign-in, paths, status words) plus *which fields a company must fill in*. Adding or fixing a provider here needs **no
    code and no deploy**; companies see the list (with support levels) when they pick their own provider.
- **Switching provider** keeps history: bills already sent keep the old account's reference; status checks for them go
  to the old account until settled.
- **Billing for Quikpair's provider**: included in the plan, per bill above the free 100 a year, or not billed — usage counted
  per company per month from the business DB into the control DB each night.

### 12.2 Data (control DB holds providers, accounts and credentials; business DB holds bills)

```
control:  einv_providers    id, code, name, mof_no, support (built_in | setup | not_supported | unchecked | test),
                            adapter (acube | qvalia | wafeq | flick | generic | sandbox), generic_config jsonb
                            (addresses, sign-in type, login / send / status / inbox paths, body template, status words),
                            company_fields jsonb ([{key, label, secret}]), docs_url, notes, enabled, timestamps
                            — seeded with the MoF list (91); "Update from Ministry list" adds new names as "unchecked"
          einv_accounts     id, public_id (for the webhook URL), owner (platform | business), business_id (null for ours),
                            provider_id, env (test | live), label, credentials_sealed (json), access_token_sealed,
                            token_expires_at, webhook_secret_sealed, partner_ref, allowance_month, warn_pct,
                            status (connected | failing | off), last_ok_at, last_error, created_by, timestamps
          einv_assignments  business_id (PK), mode (quikpair | own | off), account_id, previous_account_id,
                            provider_company_ref (sub-account / legal-entity id at the provider), keys_by (admin | company),
                            locked_by_admin, billing (included | per_bill | none), price_per_bill numeric(18,4),
                            participant_id, registration (none | pending_emaratax | registered), auto_send, receive,
                            assigned_by, timestamps
          einv_usage        business_id, month, sent, received, refused, free_used, billable — nightly from business DBs
business: uae_einv_documents, uae_einv_events, uae_einv_inbound, uae_einv_participants (§7), with account_id
```

- **Webhooks**: one URL per account, `/api/uae-einv/hook/<account public_id>` (skipped by the auth proxy, like
  `/api/whatsapp/hook/…`). For *our* accounts one URL serves many companies: the event's sub-account / legal-entity id is
  matched to `einv_assignments.provider_company_ref` to find the company, then the work runs in that company's database
  through the `jobs` queue. For own-provider accounts the account already names the company.
- **Who may do what**: provider list and our accounts — super admin only. Assignment — super admin. A company's own keys —
  `uae_einvoice.setup` in the company, only when mode = own, `keys_by = company` and not locked. Every change goes to the
  platform log (docs/29).
- Credentials are sealed with the secret box and never shown again (same rule as storage and WhatsApp keys).
- The `UaeProvider` interface (§6.2) is built from `einv_providers.adapter` + the account's credentials; the generic
  adapter reads its set-up from `generic_config`, so a "works with setup" provider is pure data.

### 12.3 Phases (fit into §9)

- **U2** gains: the three control tables + `einv_usage`, the UAE-only wizard step and Super admin › Business › E-invoicing (UAE) tab, Super admin ›
  E-invoicing (Companies, Our provider accounts, Provider list seeded with the 91), migration of today's
  `settings.uae.asp` into an own-provider account.
- **U3** gains: sub-account creation and Peppol registration for Quikpair's provider (A-Cube legal entities, Qvalia partner API),
  webhook routing by sub-account, allowance warnings.
- **U5** gains: usage and billing per company, platform alerts (go-live within 60 days and not connected, failing accounts).

Open for the user: (a) is "Quikpair's provider" the default for new UAE companies, (b) billing choice per company or per plan,
(c) may a company leave Quikpair's provider by itself when not locked, or only by asking support?

### 12.4 Built (2026-12-04, branch `claude/uae-einvoicing-plan-d1016b`)

| Part | Where |
|---|---|
| Control tables `einv_providers`, `einv_accounts`, `einv_assignments`, `einv_usage` (migration 0078; in `CONTROL_ONLY`) | `lib/db/schema/einvoice.ts` |
| Catalogue of the Ministry's 91 + a practice provider, seeded into `einv_providers` the first time the screens open; "Update from Ministry list" adds missing names, never overwrites | `lib/uae/provider-catalogue.ts` |
| Adapters: `generic` (the configurable REST connector, set-up kept as data on the provider row, keys on the account), `sandbox` (practice provider: no network, correct bill = delivered), `acube` and `qvalia` (built in, §12.5). Wafeq / Flick adapters are named but **not built** — an account on one refuses with a plain message | `lib/uae/providers.ts`, `lib/uae/adapters/*` |
| Routing: Super admin's choice wins; a company with no choice keeps its Settings set-up (`settings.uae.asp`). The account a bill went through is kept in `meta.pintAe.accountId`, so status checks go there after a switch. Sign-in refusals mark the account "failing" | `services/uae-einv.ts`, `services/asp.ts` |
| Super admin › E-invoicing (UAE): Companies / Our provider accounts (add, edit, test, switch off) / Provider list (filter, edit set-up by form, add, update from Ministry list) | `app/(admin)/admin/einvoicing`, `components/admin/EinvoicingAdmin.tsx`, `services/uae-einv-admin.ts` |
| Business › E-invoicing (UAE) tab (UAE only): the three cards, our account / its own provider + keys or "the company enters them", lock, billing, Peppol ID, registration, revenue group, auto-send, test | `components/admin/EinvoicingTab.tsx` |
| New-business wizard step 6 (only when the country is the UAE) | `components/admin/NewBusinessForm.tsx` |
| Company Settings › UAE VAT & e-invoicing: "Your e-invoicing provider" card — read-only on Quikpair's provider or when locked, provider + keys when left to the company; replaces the hand set-up once Quikpair has chosen | `app/(app)/settings/uae/ProviderCard.tsx` |
| Tests | `tests/uae-providers.test.ts`, `tests/uae-einv-admin-db.test.ts`, `tests/uae-asp-db.test.ts` (routing, practice, own provider, switch, failing sign-in) |

Not built yet (next): the webhook route `/api/uae-einv/hook/<public_id>`, the login → token / JSON-template upgrade of the
generic connector, creating the company at the provider and
Peppol registration by API, nightly `einv_usage` counts and billing, the business-DB `uae_einv_*` tables (bill status
still lives in `documents.meta.pintAe`), and new permission keys (the company card uses `settings.business`).

### 12.5 A-Cube and Qvalia adapters (2026-12-04, branch `claude/uae-acube-qvalia`)

| Part | Where |
|---|---|
| **A-Cube** (#61): login `POST common.api.acubeapi.com/login {email, password, environment}` → 24 h JWT, kept sealed on the account row (`access_token_sealed`, `token_expires_at`) and reused until 5 min before it ends; a 401 signs in once more. Bills `POST /invoices`, credit notes `POST /credit-notes` (raw PINT AE XML), status `GET /invoices/{uuid}` — processed → sent, delivered / accepted → delivered, rejected → rejected. Test = `GET /legal-entities`. Hosts `ae-sandbox.api.acubeapi.com` / `ae.api.acubeapi.com`. Account fields: login email (username) + password (secret) | `lib/uae/adapters/acube.ts`, `adapters/token.ts` |
| **Qvalia** (#62): `Authorization: <api key>`; direct `POST /transaction/{reg}/invoices/outgoing` or, on a **partner account**, `/partner/{partnerReg}/transaction/{childReg}/…` — the child is the company's "Company at the provider" (`providerCompanyRef`). `Idempotency-Key` from bill number + file hash; 409 = already there; 422 = refused. Status `GET …/action/invoice/outgoing/status/{id}`. Test = `POST /token/{reg}`. Hosts `api-test.qvalia.com` / `api.qvalia.com`. Account fields: account (or partner) number + API key | `lib/uae/adapters/qvalia.ts` |
| Catalogue rows for A-Cube and Qvalia are upgraded to "Built in" on the next screen open (only rows still generic / unchecked — a hand edit is kept). Saving an account clears its kept token | `services/uae-einv-admin.ts` (`ensureCatalogue`, `saveAccount`) |
| **How to connect** panel (folded) under the account form, the company's own-provider keys and the company Settings card: plans + price note, sign-up link, docs, what to type, steps; "one account for many companies" note on Super admin | `lib/uae/adapters/guides.ts`, `components/einv/ConnectGuide.tsx` |
| Tests with a fake provider (no network) | `tests/uae-adapters.test.ts`, `tests/uae-providers.test.ts` |

To check in each sandbox before the first live bill (not confirmed from the public docs): A-Cube — the sandbox login host
(`common.api…` vs `common-sandbox.api…`), the error body shape and that `Content-Type: application/xml` is what
`/invoices` wants; Qvalia — the credit-note path (`/creditnotes/outgoing`), the status words, and whether the invoice
status path also answers for credit notes. Webhooks for both are still to do (status comes by the 15-minute poll).

### 12.6 Charges per company on Quikpair's provider (2026-12-04, branch `claude/uae-einv-charges`)

Asked 2026-12-04: not part of the plans — Super admin sets it per company, only when the company uses **Quikpair's
provider** (we buy one provider plan and split it). A company on its own provider pays that provider; we charge nothing.
Mock-up: `docs/mockups/uae-einv-charges.html`.

| Part | Where |
|---|---|
| Terms on `einv_assignments`: `billing` (included = bills included, extras charged · per_bill = every bill · none), `bills_included`, `bills_per` (month / year), `price_per_bill` (AED per extra bill), `over_limit` (charge = keep sending · hold = stop until bills are added), `warn_pct`. Migration 0080 | `lib/db/schema/einvoice.ts` |
| `einv_payments` (control only): a pack of bills added to a period (bills > 0, paid with it) or a payment for extras (bills = 0) | same, `drizzle/0080_uae_einv_charges.sql` |
| Counting: each bill the provider takes adds 1 to `einv_usage.sent` for its month (business time zone); refused bills go to `refused` and are free. Counted on every account route, charged only on Quikpair's | `services/asp.ts` (`aspSendJob`), `services/uae-einv-charges.ts` (`recordUsage`) |
| Rules: allowed = included + added; extras = sent − allowed at the price (decimal.js, rounded once on the total); due = extras − paid for extras; warn at `warn_pct`; on hold a bill past the limit is kept as `meta.pintAe.status = "waiting"` and queued again when bills are added or the terms change | `lib/uae/charges.ts`, `releaseWaitingBills` in `services/asp.ts` |
| Super admin › Business › E-invoicing (UAE): "Charges for e-invoices" box (saved with the tab), then the period's tiles, bar, statement by period, **Add bills** and **Record payment** | `components/admin/EinvoicingTab.tsx`, `components/admin/EinvChargesPanel.tsx`, `services/uae-einv-admin.ts` (`adminEinvAddBills`, `adminEinvRecordPayment`) |
| Company Settings › UAE VAT & e-invoicing card: "Your e-invoices" bar and notice at the warn level, when used up, and when bills are waiting | `app/(app)/settings/uae/ProviderCard.tsx`, `components/einv/EinvUsage.tsx` |
| Tests | `tests/uae-charges.test.ts`, `tests/uae-asp-db.test.ts` (count → hold → add bills → sent) |

Limits of this first cut: the statement uses today's price and included bills for past periods; on hold, two bills sent
at the same moment can both pass the last free slot; bills added count in the current period only; payments live in
`einv_payments`, not with plan payments (Payments tab); no invoice to the company is made — Super admin collects and
records it. Received bills are not counted yet (inbound not built).

What a bill costs us (2026-12-04, §6.7): Qvalia partner €50 / month + €0.06 a message ≈ AED 0.26–0.70 a bill depending on
volume (the only public reseller price); market AED 0.15–2 a bill; providers must give each business 100 free a year.

### 12.7 Which customers get an e-invoice (2026-12-04, branch `claude/uae-einv-scope`) — U-C3 and U-C15 built

| Customer | E-invoice | Peppol address |
|---|---|---|
| Walk-in customer, or a person (no TRN) | not sent — B2C is out of scope | — |
| Anyone with a valid TRN (a business, or a person who is a sole trader) | sent, 380 / 381 | `0235:<first 10 digits of the TRN>` |
| A business **not VAT-registered** (no TRN) | sent, reported to the FTA only | `0235:9900000098` |
| A **business abroad** (VAT registration "Abroad (export)") | sent, exports flag | `0235:9900000099` |
| A person abroad | not sent (B2C) | — |
| "In our own VAT tax group" ticked | not sent until 31 Dec 2028 | — |

- One rule for queueing, the XML, the sale page and the Settings counts: `einvScope()` in `lib/uae/scope.ts`.
- Customer form, UAE only: **A person / A business** up front on the main card; for a business, *VAT registration*
  (VAT-registered / Not VAT-registered / Abroad) and the **TRN — required for a VAT-registered business**, 15 digits
  starting 100 (`uaeTaxProblem`, checked in the service). A new business starts as VAT-registered; a TRN on a contact
  marked "not registered" makes it registered. A live line says whether the customer gets an e-invoice.
- Migration 0081: `contacts.einv_excluded` (same VAT tax group).
- Not yet: a buyer's own TIN when it has no TRN (always the predefined `9900000098` for now), and a foreign buyer's own
  Peppol ID (always `9900000099`).
- Tests: `tests/uae-scope.test.ts`, `tests/uae-asp-db.test.ts`.

### 12.8 Send times (2026-12-05) — straight away or at set times

- Settings › UAE VAT & e-invoicing › *When bills are sent to your provider*: **Straight away** (default) or **At set
  times of the day** (up to 6, shop time zone), in `businesses.settings.uae.sendSchedule` — same card and rule as ZATCA
  (docs/36 §7, `lib/einv/send-schedule.ts`, `components/einv/SendScheduleCard.tsx`).
- `queueAspTx` gives the `asp_send` job `run_after` = the next set time, never more than 20 hours after the bill (the
  FTA's reporting timeline is not published yet; the cap can follow it). **Send** on a bill and releasing bills held
  for the bill limit (`force`) always send straight away.
- No migration, no new permission (`settings.business`). Logged (`uae_einv` / `send_schedule`).
- Not yet: a DB test of the held `asp_send` job (the rule itself is covered by `tests/send-schedule.test.ts`).

## 10. Sources (accessed 2026-12-04 unless noted)

Official — Ministry of Finance (mof.gov.ae):
- eInvoicing page (legislation, model; "last updated 03/12/2026"): https://mof.gov.ae/einvoicing
- Ministerial Decision 243/2025 (the system; Sep 2025): https://mof.gov.ae/wp-content/uploads/2025/10/Ministerial-Decision-no.-243-of-2025-on-the-Electronic-Invoicing-System.pdf
- Ministerial Decision 244/2025 (phases; Sep 2025): https://mof.gov.ae/wp-content/uploads/2025/10/Ministerial-Decision-No.-244-of-2025-on-the-Implementation-of-the-Electronic-Invoicing-System.pdf
- Ministerial Resolution 66/2026 (ASP deadline 30 Oct 2026; file dated 14 May 2026): https://mof.gov.ae/wp-content/uploads/2026/05/Ministerial-Resolution-No.-66-of-2026-Amending-Certain-Provisions-of-Ministerial-Resolution-No.-244-of-2025-Regarding-the-Implementation-of-the-Electronic-Invoicing-System-En-20260514.pdf
- Ministerial Decision 197/2026 (amends MD 243: exclusions, 14 business days, storage, outage article repealed; in force 1 Oct 2026): https://mof.gov.ae/wp-content/uploads/2026/10/Ministerial-Decision-No.-197-of-2026-–-Amending-Certain-Provisions-of-Ministerial-Decision-No.-243-of-2025-on-the-Electronic-Invoicing-System_En.pdf
- Ministerial Decision 168/2026 (ASP accreditation; replaces MD 64/2025): https://mof.gov.ae/wp-content/uploads/2026/10/Ministerial-Decision-No-168-of-2026-on-Eligibility-criteria-and-Accreditation-Procedure-EN-FINAL.pdf
- Cabinet Decision 173/2026 (penalties; PDF 30 Oct 2026; replaces CD 106/2025): https://mof.gov.ae/wp-content/uploads/2026/10/Cabinet-Decision-No.-173-of-2026-On-the-Violations-and-Administrative-Penalties-Resulting-from-Violation-of-the-Legislation-Regulating-the-Electronic-Invoicing-System_En.pdf
- UAE Electronic Invoicing Guidelines v2.1 (25 Nov 2026): https://mof.gov.ae/wp-content/uploads/2026/10/UAE-Electronic-Invoicing-Guidelines_En.pdf
- UAE Electronic Invoice Mandatory Fields v1.1 (28 Oct 2026): https://mof.gov.ae/wp-content/uploads/2026/10/UAE-Electronic-Invoice-Mandatory-Field-Requirements.pdf
- UAE eInvoicing Programme deck (Oct 2026): https://mof.gov.ae/wp-content/uploads/2026/10/UAE-eInvoicing-Programme-Oct2026.pdf
- Accredited Service Providers list (91): https://mof.gov.ae/en/about-us/initiatives/einvoicing/einvoicing-accredited-service-providers-asps/
- News, targeted amendments (10 May 2026): https://mof.gov.ae/en/news/ministry-of-finance-announces-targeted-amendments-to-einvoicing-system-decisions/
- News, amendments to ease the burden (19 Oct 2026): https://mof.gov.ae/en/news/ministry-of-finance-amends-electronic-invoicing-regulations-to-ease-the-burden-on-businesses/

Official — Federal Tax Authority (tax.gov.ae; partly out of date, still cites MD 64/2025 and CD 106/2025):
- UAE e-Invoicing page and FAQ (last updated 27 Nov 2026): https://tax.gov.ae/en/taxes/Vat/uae.einvoicing.aspx
- News, comply with deadlines (25 Oct 2026): https://tax.gov.ae/en/media.centre/news/federal.tax.authority.calls.on.persons.subject.to.einvoicing.to.comply.wit.the.prescribed.legal.deadlines.and.avoid.administrative.penalties.aspx

Official — OpenPeppol:
- UAE index (PINT AE, PINT AE SB, TDD; PDK 1.4.4, 29 Jul 2026): https://docs.peppol.eu/poac/ae/
- PINT AE Billing BIS 1.0.4: https://docs.peppol.eu/poac/ae/pint-ae/bis/
- PINT AE release notes (1.0.4, 2 Jun 2026): https://docs.peppol.eu/poac/ae/pint-ae/specialized-release-notes/
- UAE Tax Data Document 1.0.4: https://docs.peppol.eu/poac/ae/ae-tdd/bis/

Providers (vendor documentation, not official):
- A-Cube UAE docs: https://docs.acubeapi.com/documentation/gov-ae/ (send, formats, webhooks/types, legal-entities/onboarding, environments/sandbox); sandbox sign-up https://www.acubeapi.com/en/uae/sandbox
- Qvalia: https://qvalia.com/uae-e-invoicing-solutions-peppol-pint-ae/, https://qvalia.com/pricing/, https://qvalia.com/partner/embedded-peppol/, https://api.qvalia.io/api-documentation/apis/partner-api/
- Flick Network: https://docs.flick.network/global-einvoicing/uae-einvoicing, https://docs.flick.network/e-delivery/peppol
- Complyance: https://docs.complyance.io/countries/ae/onboarding/, https://docs.complyance.io/partner-platform/, https://complyance.io/pricing
- Avalara: https://github.com/avadev/Avalara-SDK-PHP (EInvoicing DocumentsApi), https://www.avalara.com/us/en/blog/uae-e-invoicing-mandate-2026-readiness-asp-pint-ae.html
- Pagero partner guidelines: https://pagero.github.io/partners/partner-integration-guidelines

## 11. Not final / open questions

Not final in the rules:
- **FTA reporting timeline** — "prescribed by the Minister", not yet published.
- **B2C** — no date; **excluded persons** — no decision yet; **HS codes** — optional, date "to be announced".
- **TIN source** — Guidelines v2.1 say first 10 digits of the TRN; Mandatory Fields v1.1 say of the *Corporate Tax* TRN;
  the Guidelines admit the two can differ. → the app keeps a TIN field that defaults from the TRN and can be changed.
- MR 66/2026, MD 197/2026 and CD 173/2026 PDFs carry blank signing dates; Gazette dates not confirmed.
- B2C-only businesses: FTA FAQ says they need an ASP if they *receive* B2B supplies; MD 244 Art 5(2) says a person dealing
  only in B2C is not subject — not fully consistent.

For the user:
1. Do any current UAE customers have revenue ≥ AED 50M (live 1 Jan 2027)? That decides whether U1 + U2 must ship this month.
2. A refused bill: re-send under the **same number** (nothing reached the buyer) or issue a new number? No official rule; we
   propose the same number, to confirm with the first ASP.
3. Which ASPs have the customers already appointed? Any already chosen move that adapter forward.
4. Receive supplier bills in the first release (U4), or send-only first?
5. **Commercial model**: each shop signs its own ASP contract and pastes its keys (works with every adapter), or we become a
   partner (Qvalia / A-Cube partner programme) and include e-invoicing in our plans (one integrator account, sub-accounts
   per business)?
6. Businesses not registered for VAT (480 commercial invoices) — in the first release or later?
7. For buyers on predefined endpoints (not on Peppol, exports), print / WhatsApp the PDF as today — confirm.
8. A buyer with a TRN who is **not on Peppol yet** (e.g. its own go-live is later): keep retrying, or after a set time send
   to the predefined `0235:9900000098` ("not subject") so the 14-business-day limit is met? The Guidelines define 98 for
   buyers not subject to e-invoicing; whether a not-yet-live buyer counts is to be confirmed with the first ASP. The mock-up
   asks the owner rather than doing it automatically.

Provider survey sources (vendor pages, accessed 2026-12-04): Wafeq https://docs.wafeq.com/uae-einvoicing · DocFlow
https://www.docflow.ae/api · Azdan https://www.azdan.com/uae-einvoice/docs/get-started · Fonoa https://docs.fonoa.com ·
Ravera https://www.ravera.ae · ecosio https://connect.ecosio.com/ · Orchida (via NamaERP)
https://docs.namasoft.com/en/modules/invoicing/uae-orchida-einvoice-guide.html · Cygnet
https://www.cygnet.one/products/e-invoicing/uae-api-onboarding/ · Taxilla https://www.taxilla.com/eninvoice-uae · Zoho
https://www.zoho.com/books/kb/e-invoicing/peppol-access-point.html · plus the provider pages listed in §10.
