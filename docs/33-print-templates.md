# 33 — Print templates: one library, chosen per company, for every document

**Status:** P0–P4 built, P5 text mode built (2026-12-01). P0: `PrintDoc`, the sale builder, blocks, one route. P1: the eight built-ins (`a4.standard`, `a4.saudi`, `a4.uae`, `a4.india`, `a4.minimal`, `t80.standard` 80/58, `t80.saudi`, `t80.india`), QR bottom-left / bottom-centre, country locks. P2: `print_templates` / `print_template_versions` / `print_assignments` (migration 0074), the resolver (branch → business → frozen → country pack), the version frozen in `documents.meta.print` when a sale is finalised, Settings › Print templates (Documents, Library, the editor with live preview, versions, reset). P3: `/print/doc/<slug>/<id>` for sale, delivery note, sale return (credit note), quotation, sales order, purchase (PO / GRN) and purchase return (`lib/print/build/document.ts`). P4: job card, repair receipt, rental agreement, used-device buy slip, account and commission statements, payslip, final settlement and the register day report sit on `PrintShell` (the company's header, heading and footer). P5: the network receipt is the PrintDoc through the shop's thermal template (`lib/print/text.ts`, width = the printer's characters per line) and ESC/POS can print picture lines (`escpos.ts imageLine`, GS v 0). **Not yet:** the browser drawing Arabic lines into those pictures and a printer `mode` (text / raster) setting; payment receipt; debit notes (the app has no debit-note document yet); KOT still prints from `renderKot`; `i/[publicId]` is not on the templates. Design mock-ups: the canvas "Standard print templates — A4 + thermal (KSA QR)" (pages *Template library*, *Template settings*, *Audit & first draft*).

**Goal.** Every printout in the app (sales invoice, POS bill, credit/debit note, quotation, sales order, purchase order, repair job, rental agreement, used-device slip, statements, …) comes from **one template library**. A company picks a template per document, and per branch if it wants. The default is the good standard one. The header, headings, columns, footer, QR and style are edited from a settings screen, not in code. Country templates (Saudi, UAE, India) ship built in. On every tax document the QR sits at the bottom.

This replaces Part 2 of `modules/tax-and-invoice-templates.md` where the two differ (see §3, Decision).

---

## 1. What exists today (audit, 2026-12-01)

26 printouts. Every page under `src/app/(print)` carries its own inline CSS, so there is no shared header, parties, totals or footer.

| Area | Print | Where | Paper | Saudi QR |
|---|---|---|---|---|
| Sales | Sales invoice | `print/sales/[id]` → `A4Invoice.tsx` | A4 | yes, **top-right** |
| | POS bill (browser) | `print/sales/[id]` receipt branch | 80 mm | yes, bottom |
| | POS bill (network / Bluetooth) | `services/print.ts` `renderBill` (+ `sale-receipt.ts`) | 48-col text | if passed |
| | Sales order / token | `print/sales/[id]` order branch | 80 mm | n/a |
| | Kitchen ticket | `services/print.ts` `renderKot` | text | n/a |
| | Sales return / credit note | **none** (`getSale` reads `type = 'sale'` only) | — | **missing** |
| | Quotation | **none** (type exists in `documents.type`) | — | n/a |
| | Public invoice | `i/[publicId]` | screen | **missing** |
| | Customer statement | `s/[token]` | A4 | n/a |
| Purchases | Purchase order / GRN | `print/purchases/[id]` | A4 | n/a |
| | Purchase return / debit note | **none** | — | n/a |
| Repairs | Job card · intake receipt · sticker (card and sticker also on the shop's own layout: modules/repair.md §Print layouts) | `repairs/[id]/card`, `/receipt`, `/sticker` | A4 / 80 mm / label | tracking QR |
| | Repair bill | via the sales invoice | A4 / 80 mm | yes |
| Rentals | Agreement | `rentals/[id]/agreement` | A4 | n/a |
| Used devices | Buy slip · tag · register/report | `used-devices/print/*` | A4 / 58 mm | n/a |
| Cash & HR | Register close · account statement · settlement · payslip · commission | `print/register`, `print/account`, `print/settlement`, `print/payslip`, `commissions/statement` | 80 mm / A4 | n/a |
| Reports · labels | Report prints · barcode labels | `print/reports`, `repairs/reports`, `labels` | A4 / label | n/a |

India defaults that leak into every country, and must go in P0:
- `A4Invoice.tsx`: "GSTIN:" for the customer's tax number, the "GST" column heading, `en-IN` number grouping, the `Asia/Kolkata` fallback.
- `amountInWords(sale.grandTotal)` with no currency, so a Saudi invoice reads "Rupees … Paise" (`lib/words.ts` defaults).
- `renderBill`: `en-IN` / `Asia/Kolkata` defaults, and "Thank You! Visit Again!" printed after the footer text, so it appears twice.

Already in place and kept: `lib/zatca/qr.ts` (Phase 1 TLV), `services/zatca.ts` + `lib/zatca/ubl.ts` (Phase 2 signing, **credit 381 / debit 383 already supported** for `sale_return`), `lib/tax-system.ts` (`taxWords`, `invoiceTitle`), India IRN on the A4 invoice (`einvoiceMetaOf`), `qrcode` (SVG), `lib/print/escpos.ts`, `bitmap.ts`, `glyph-render.ts` (canvas → 1-bit, used by labels today).

## 2. The template library (built in)

| Key | Name | Paper | For |
|---|---|---|---|
| `a4.standard` | Standard (**default**) | A4 / A5 | any country, every document |
| `a4.saudi` | Saudi · boxed bilingual | A4 | ZATCA tax / simplified invoice, credit and debit note. Every field boxed with EN label · value · AR label, seller and buyer national address, bilingual column headings, QR box bottom-left |
| `a4.saudi-grid` / `a4.saudi-grid-ar` | Saudi · ruled e-invoice (EN + AR / Arabic alone) | A4 | Black and grey grid: heading in the middle, details (ZATCA UUID once signed), Seller \| Buyer, unit price · discount · taxable · VAT % · VAT · total per line, payments beside totals, and a bank · QR · address box at the foot (bank details from Footer › Bank). Added 2026-12-15 (docs/34) |
| `a4.uae` | UAE · FTA tax invoice | A4 | supplier + customer TRN, VAT 5 % per line, AED, tax credit note, proforma |
| `a4.india` | India · GST tax invoice | A4 | GSTIN + state code, place of supply, HSN/SAC, CGST+SGST or IGST, HSN summary, IRN/ack, copy label (original / duplicate / triplicate), UPI or e-invoice QR |
| `a4.minimal` | Minimal · letterhead | A4 | letterhead image; quotation, delivery note, payment receipt, agreements |
| `t80.standard` | Standard 80 mm (also 58 mm) | 80 / 58 mm | every thermal print |
| `t80.saudi` | Saudi 80 mm · bilingual | 80 mm | simplified invoice / credit note: standard header (logo, Arabic + English name, national address on one line), VAT and CR no. as EN · number · AR rows, heading in a black band, bill details as rows (cashier; customer, with a phone row only when the bill has one), bilingual item table, total excl. VAT + VAT 15% + boxed total incl. VAT, large QR with its caption, bilingual thank-you (2026-12-05) |
| `t80.saudi-top` | Saudi 80 mm · title on top | 80 mm | as `t80.saudi`, but the header as most Saudi shops print it: "SIMPLIFIED TAX INVOICE - فاتورة ضريبية مبسطة" on one line at the top, then name, national address and "VAT NO - … - الرقم الضريبي" / "CR NO - … - السجل التجاري" lines; no heading band (back to the band and VAT rows under an HTML header) (2026-12-17) |
| `t80.india` | India GST 80 mm | 80 mm | HSN per line, CGST/SGST summary, UPI QR, "Bill of supply" switch |
| `t80.market-india` / `-saudi` / `-uae` | Supermarket 80 mm (IN / SA / AE) | 80 / 58 mm | Numbered lines (code · qty unit × MRP · tax % · amount, HSN), net / discount / round off, big total + words, payments side by side, tax table by rate, served by · items · qty, terms. Price name from Labels › Rate (MRP by default; JRP, Price…). Added 2026-12-07 (docs/34) |
| `t80.kitchen` | Kitchen 80 mm | 80 mm | KOT (today's `renderKot`, restyled) |

**Every template uses the same six blocks:** header · title · details strip · parties · items · footer (words, notes, totals, **QR**, signature). The QR spot is fixed: bottom-left on A4, bottom-centre on thermal. Its kind is set per document: ZATCA on Saudi tax documents, IRN or UPI in India, a tracking link on repair documents, none on others.

> To add a template to this library, follow [docs/34](34-adding-a-print-template.md).

## 3. Decision: built-in templates in code + a settings JSON (not HTML editing)

Part 2 of `modules/tax-and-invoice-templates.md` planned admin-editable Liquid/HTML templates. **Change:** built-in templates are **React server components** in the repo. A company copies one and edits a **typed settings object**: header, headings, labels, columns, footer, QR, style. Nobody writes HTML.

Why: tax layouts must stay correct (ZATCA, FTA and GST fields can't be removed by mistake). They render the same on Workers, in the desktop app and on Android. They are fast, unit-testable, and a fix to a built-in reaches every company that hasn't overridden that field. This is also how the aipos reference works: a fixed design list plus labels and on/off settings per layout (`aipos/app/InvoiceLayout.php`, `invoice_layout/create.blade.php`). We do it per document and per branch, with versions.

Raw HTML/Liquid templates stay a possible **P6** for power users. Nothing below depends on them.

## 4. Data

### 4.1 Document kinds (what can be assigned)
`sale_invoice` (B2B) · `pos_bill` (B2C / simplified) · `credit_note` · `debit_note` · `quotation` · `sales_order` · `delivery_note` · `payment_receipt` · `purchase_order` · `goods_received` · `purchase_return` · `repair_job_card` · `repair_receipt` · `rental_agreement` · `used_buy_slip` · `customer_statement` · `account_statement` · `payslip` · `register_close` · `kot`.
Repair bill = `sale_invoice` / `pos_bill` (a sale), as today.

### 4.2 Tables (business DB, every row has `business_id`)
```sql
create table print_templates (              -- a company's copy of a built-in, with its settings
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  base_key text not null,                   -- 'a4.saudi' — which built-in it renders with
  name text not null,                       -- 'Saudi boxed — Olaya'
  settings jsonb not null default '{}',     -- TemplateSettings (4.3); missing keys = the built-in's default
  version int not null default 1,
  is_active boolean not null default true,
  created_by bigint, created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz
);
create table print_template_versions (      -- every save; a bill prints with the version it was issued under
  id bigint generated always as identity primary key,
  business_id bigint not null, template_id bigint not null references print_templates(id) on delete cascade,
  version int not null, settings jsonb not null, saved_by bigint, saved_at timestamptz not null default now(),
  unique (template_id, version)
);
create table print_assignments (            -- which template prints a document kind
  business_id bigint not null references businesses(id),
  location_id bigint references locations(id),   -- null = every branch
  doc_kind text not null,                        -- 4.1
  paper text not null,                           -- 'a4' | 'thermal'
  template_key text,                             -- a built-in key ('a4.saudi') …
  template_id bigint references print_templates(id), -- … or the company's copy (one of the two)
  copies smallint not null default 1,
  heading jsonb,                                 -- {en, ar} override of the template's heading for this kind
  unique nulls not distinct (business_id, location_id, doc_kind, paper)
);
```
**Resolution** (`lib/print/resolve.ts`): branch row → business row → country pack default (4.4) → `a4.standard` / `t80.standard`.
**Freeze:** at finalise, `documents.meta.print = { templateId, version }` is written in the same transaction. A reprint uses that version, so an edit never changes bills already issued. Seller name, address and tax number come from the document's own snapshot where one exists (the ZATCA seller address already does this).

### 4.3 TemplateSettings (zod, `lib/print/settings.ts`)
```ts
{
  header:   { mode: 'logo' | 'letterhead', logoUrl?, letterheadUrl?, nameEn?, nameAr?, lines: string[] /* ≤5 */,
              useBranchAddress: boolean, showTaxNo: boolean, showCrNo: boolean },
  headings: Partial<Record<DocKind, { en: string; ar?: string; unpaidEn?: string; unpaidAr?: string }>>,
  labels:   { number?: string; date?: string; customer?: string; /* … every printed label, EN + AR */ },
  dateFormat: 'dd/mm/yyyy hh:mm' | 'dd MMM yyyy' | 'yyyy-mm-dd',
  party:    { showAddress, showTaxNo, showPhone, nationalAddress /* KSA building/street/district/postal */ },
  columns:  { sku, hsn, discount, serial, category /* receipts: small under the item, on */, image, unitPriceIncl, taxPerLine },
  totals:   { words: 'off' | 'en' | 'ar' | 'both', taxSummary: boolean, showPaidAndDue: boolean },
  footer:   { terms?: string, bank?: string, signature: boolean, stamp: boolean, text?: string },
  qr:       { kind: 'auto' | 'zatca' | 'irn' | 'upi' | 'tracking' | 'none', size: 'small' | 'normal' | 'large' },
  style:    { accent: string, font: 'plex' | 'noto', density: 'compact' | 'normal' | 'large',
              language: 'en' | 'ar' | 'bilingual' },
}
```
Each built-in declares which keys it **locks** for its country. For example, `a4.saudi` can't turn off the buyer VAT no. on a tax invoice or the QR, and `a4.india` can't hide HSN. The settings screen shows those as on and greyed, with the reason.

### 4.4 Country packs
Seeded by country (`businessCountry`) when a business is created, and from Settings → Print templates → Pack:
- **SA:** A4 `a4.saudi` (sales / credit / debit), `t80.saudi` (POS bill, credit note), bilingual.
- **AE:** `a4.uae`, `t80.standard`.
- **IN:** `a4.india`, `t80.india`.
- **Global:** `a4.standard`, `t80.standard`.

Quotation, delivery note and payment receipt default to `a4.minimal` everywhere. Applying a pack only fills rows the company hasn't set.

### 4.5 Permissions
New keys in `lib/auth/permissions.ts`, seeded by `pnpm db:seed`: `settings.print_templates` (view and assign) and `settings.print_templates.edit` (customise / version / reset). Printing keeps the existing `*.print` keys.

## 5. Rendering

- **One data contract — `PrintDoc`** (`lib/print/doc.ts`): seller, branch, party (+ national address), meta rows, lines (with tax per line, HSN, serial/IMEI, used-device note), totals, tax summary, payments, QR payload, notes. One builder per source (`lib/print/build/*`): sale, sale return, quotation, sales order, purchase, purchase return, repair job, rental, used-device slip, payment, statements. Builders read through the existing services, filter by `business_id`, and use `decimal.js`.
- **One route — `/print/doc/[kind]/[id]?paper=a4|thermal&auto=1`** under `(print)`. It resolves the template (4.2), builds the `PrintDoc` and renders the template component. The old routes (`print/sales/[id]`, `print/purchases/[id]`, `repairs/[id]/card`, …) redirect to it, so existing buttons and the desktop app's `printPage(kind)` keep working.
- **Print preview (2026-12-08).** A print page prints itself once loaded. With "Show print preview" on it shows the page and waits for Print (Enter) instead. Two switches: the POS receipt's (Settings › Business › POS `settings.pos.print_preview`, each counter under MORE / the Screens menu, `?preview=1`), and every other print page's (Settings › Business `settings.print.preview`, each device with the tick box under the page's buttons; cookie `print_preview`, resolved in the `(print)` layout, `lib/print/preview-pref.ts`). Pages the counter opens (`?auto=1`, a hidden frame, `?preview=0`) ignore the second switch.
- **Shared blocks** (`components/print/blocks/*`): `DocHeader`, `DocTitle`, `MetaStrip`, `PartyBlock`, `ItemsTable`, `TotalsBlock`, `QrBlock`, `SignOff`. Templates arrange the blocks and set the style; country rules live in the blocks.
- **Words:** `lib/words.ts` gets a currency (from the business), the Indian lakh/crore system for INR only, and **Arabic tafqit** (`amountInWordsAr`).
- **Dates and money:** `fmtDate…(x, tz)` with the business time zone, and number grouping from the country. No `en-IN` or `Asia/Kolkata` literals.
- **Thermal on network / Bluetooth printers:**
  - **Text mode:** `renderBill` is rebuilt on `PrintDoc` + TemplateSettings (same headings, footer, QR, chars per line from the printer: 48 for 80 mm, 32 for 58 mm). Latin script only.
  - **Raster mode** for Arabic and other scripts the printer font can't print: the browser that takes the bill draws the thermal template to a canvas at the printer's dpi, packs it to 1-bit (`bitmap.ts`, as `glyph-render.ts` does for labels), and queues it as an ESC/POS `GS v 0` image job. The desktop app and the print agent do the same from the HTML.
    - **Built 2026-12-10 for the POS receipt to a network printer** (`lib/print/receipt-picture.ts`): the thermal page itself is drawn (its own CSS and fonts), 576 dots wide on 80 mm and 384 on 58 mm, black or white with no grey (only the logo is dotted), in bands of 512 rows. So Arabic, the ZATCA QR and every template setting print as on the page. Bluetooth printers take the same picture since 2026-12-30 (kitchen-orders.md §3a). Not yet: the automatic network receipt printed without a browser (still text).
  - New printer field `printers.paper_width` (58 | 80) and `printers.mode` (`text` | `raster`). Saudi businesses default to `raster`.

## 6. Settings screens (Settings → Print templates)

These follow the mock-ups. Lists use `PageHeader` + `Toolbar` + grid; the editor uses `EditorLayout` (side panel + footer Save, Ctrl+S, Esc).
1. **Documents.** One row per document kind (grouped Sales / Purchases / Repairs, rentals & used / Accounts, staff & kitchen). Columns: A4 template, thermal template, copies, heading on the print (EN/AR), branch overrides. Toolbar: branch picker, search, language on print (English / العربية / Bilingual). Country pack card with "Apply pack to all documents".
2. **Library.** Cards with live thumbnails rendered from sample data. Filters: paper (A4 / 80 / 58) and country. Actions: Preview, Duplicate & customise, Set as default. "My templates" section with Edit / Versions / Export (JSON).
3. **Customise.** A settings panel (Header, Headings, Customer block, Item columns, Totals & words, Footer & signature, QR, Style) with a live preview beside it. Preview with a recent real document or sample data, paper picker, Download PDF, Print a test. Save makes a new version. Also: Save as a new template, Reset to built-in, Versions (restore any).

### 6.1 The company's own design (2026-12-01, after P5)

In the editor (Settings › Print templates › a company template), on every template, A4 and thermal:
- **Header › Top of the page: My own HTML.** The company pastes its header as HTML. Fill-in fields are `{{name}}`, `{{name_ar}}`, `{{branch}}`, `{{address}}`, `{{phone}}`, `{{email}}`, `{{tax_label}}`, `{{tax_no}}`, `{{cr_no}}`, `{{logo}}` (for `<img src>`), `{{title}}`, `{{title_ar}}`, `{{number}}`, `{{date}}` and `{{customer}}`. On A4 it runs across the page, with the heading and numbers under it (like a letterhead).
- **Footer › Footer HTML.** Same rules. When filled, it prints at the bottom in place of the footer text.
- **Layout (drag and drop).**
  - *Page sections:* the template's sections (header, heading, details, customer, items, totals, HSN summary, QR, terms, signature, footer…) dragged into any order, or hidden.
  - *Items table columns:* dragged into any order. `#`, Rate, Taxable and the optional columns can be hidden. Item, Qty and Amount always print.
  - Rows can also be moved with ↑ / ↓, because tablets don't drag. Stored in `settings.layout`.
  - *On the page itself:* in the editor's preview, any section and any column heading can be dragged to a new place. Pointing at one shows its name and a Hide button (`components/print/arrange.tsx`). Real prints render without these wrappers.
  - *Rows and columns:* the page is rows → columns → sections (`layout.join` starts a new column, `layout.stack` puts a section under the one before it in its column; `toGrid` / `arrangeMove` in `lib/print/settings.ts`). Dropping a section on another's left or right edge makes a new column beside it. Dropping on its top or bottom half puts it above or below: inside that column when the target shares a row, else in a row of its own. "Own row" takes it out again.
  - *Bottom of A4 bills:* amount in words, tax summary, payments received, notes and the totals box are separate sections (`bottomParts` in `blocks/a4.tsx`). By default words, tax summary, payments and notes are stacked on the left with the totals beside them (`BOTTOM_LAYOUT`), so the QR can go between payments and totals, words can go below payments, and so on.
  - *Alignment:* ⇤ ↔ ⇥ on a section's chip places it left, centre or right at its own width (`layout.align`; pressing the active button again returns it to the template's place).
  - *Widths:* drag the right edge of an items-table heading (`layout.widths[<column>]`, % of the table) or the edge between two columns of sections (`layout.widths["sec:<first key>"]`, % of the row). Double-click resets.
  - *Single fields:* a red − on each field the company may drop (our branch, address, phone, tax / CR no.; the customer's company, address, phone, tax no.; details rows; dates and references; totals rows…: `FIELD_LABEL`). Fields that have a switch turn the switch off (`FIELD_FLAG`); the rest go to `layout.hiddenFields`, listed under Layout › Hidden fields with Show. Fields a country needs have no − (ZATCA: date, VAT nos., seller address, taxable value and VAT; GST: GSTINs, states, reverse charge).
  - A section key added to a template later goes after the key before it in the template's own order, so companies' saved orders keep working (`orderKeys`).
  - The preview shows a marked "QR prints here" placeholder when the sample bill has no QR (no ZATCA / e-invoice), so its place can be seen and moved.
  - A section a country needs always prints, even when hidden (`TemplateDef.required`). Examples: ZATCA's heading, details, parties and QR; FTA's TRN band; GST's recipient and HSN summary. The Saudi VAT columns can't be hidden either.
- **Style.**
  - Main colour, text, light text, lines and the table heading background (A4).
  - Font: sans, serif, mono or condensed.
  - Page margin (A4).
- **Custom CSS.** For anything else. It is nested under `.tpl` with CSS nesting, so its rules reach only the printed page, never the app around the preview.

**Safety (`lib/print/html.ts`).**
- HTML is rebuilt from an allow-list of layout tags and attributes. Scripts, frames, forms, SVG, event handlers, `javascript:` links and unsafe `style` values are dropped.
- Images must be `https:` or `data:image`.
- CSS loses `@import`, `</style`, `expression()`, `behavior:` and non-https `url()`.
- It is cleaned when it is saved (`services/print-templates.ts`) and again when it prints.
- The ESC/POS text receipt (network printers) can't print HTML. It keeps the name lines and the template's order of totals.

## 7. Phases

| Phase | Scope | Done when |
|---|---|---|
| **P0 Foundation** (M) | `PrintDoc` + builders for sale / sale return / purchase; shared blocks; `lib/words.ts` currency + Arabic tafqit; remove the India literals (§1); `/print/doc/[kind]/[id]` with the sales invoice + POS bill moved onto it (old route redirects) | the current sales invoice and POS bill print the same as today on the new route, in IN, SA and AE businesses, with the right words and labels; tests pass |
| **P1 Built-in templates** (L) | `a4.standard`, `a4.saudi`, `a4.uae`, `a4.india`, `a4.minimal`, `t80.standard` (80 + 58), `t80.saudi`, `t80.india`; QR bottom on all; locked fields per country | each template × each doc kind it supports renders in a snapshot test; ZATCA QR still decodes to the same TLV / signed QR |
| **P2 Settings + assignments** (L) | migration for 4.2 tables; `settings.ts` zod; resolver; country packs + seed; Documents / Library / Customise screens; permissions; version freeze in `meta.print` at finalise | a company picks Saudi boxed for sales and Minimal for quotations, edits the heading and logo, and a reprint of an old bill still shows the old version |
| **P3 Missing documents** (M) | credit note and debit note (Saudi QR, original invoice no. + reason, Phase 2 signing already exists); quotation; delivery note; payment receipt; purchase return; `i/[publicId]` uses the template + QR | every row of the audit table has a print, and none is missing a required QR |
| **P4 Move the rest** (M) | purchase order / GRN, repair job card + receipt, rental agreement, used-device slip, statements, payslip, register close, KOT onto the blocks | no print page keeps its own inline CSS except labels and reports |
| **P5 Thermal raster** (M) | `printers.paper_width` / `mode`; browser + desktop + agent raster path; `renderBill` on `PrintDoc` | a Saudi bill prints Arabic and the QR on a network 80 mm printer and on Bluetooth from the tablet |
| P6 (later, optional) | raw HTML/Liquid custom templates, export/import between businesses | only if a customer needs a layout settings can't express |

Update `docs/17-implementation-status.md` in the same commit as each phase milestone.

## 8. Tests
- `lib/words`: EN (SAR/AED/USD), Indian lakh/crore, Arabic tafqit (0, 1, 2, 11, 100, 1 000, 1 000 000, halalas).
- Resolver: branch → business → pack → default; `template_id` vs `template_key`; a frozen version wins on reprint.
- `zatcaTlv` and the Phase 2 QR unchanged by the move; the QR is present on every SA tax kind (sale, simplified, credit, debit).
- Locked fields can't be switched off through the action (server-side, not just the UI).
- Render snapshot per template × kind (HTML), plus text-mode ESC/POS widths at 32 / 48 columns.

## 9. Open points
- **Saudi reference:** the user will share the boxed layout they see used in Saudi. `a4.saudi` is drawn from the usual ZATCA layout until then.
- Final field list for SA / AE / IN to be confirmed with an accountant before P1 ships.
- A5 (half-page) as a scaled A4, or its own layout? Proposed: scaled A4 for P1.
