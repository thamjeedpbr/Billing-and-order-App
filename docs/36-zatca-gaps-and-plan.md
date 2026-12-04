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
2. 🟡 **Phase B — documents (D1–D3)**, mock-up `docs/mockups/zatca-phase-b.html`:
   - ✅ **B1 (D1, D2) — built 2026-12-04**: "Lower the price" (credit note 381, price only, no stock) and "Charge more"
     (debit note 383, `DBN-`) on a signed bill; a money-only credit note is refused while Phase 2 is on (it must name a
     bill — the mock-up's bill picker on the ledger screen was not built; the message sends the user to the bill).
   - **B2 (D3)**: advance invoice 386 (`ADV-`) when an advance is taken, deducted on the final bill.
3. **Phase C — life cycle (L1, L3):** certificate renewal, XML archive ZIP.
4. **Phase D — monitoring (M1–M7):** notifications, deadline timer, charts, response times, job health, admin monitor,
   send history.

UI changes (Bills / Monitor / customer form / POS prompts) get a mock-up first, as before.
