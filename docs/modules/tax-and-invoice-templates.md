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

**Country add-ons**
- **Saudi Arabia — ZATCA Phase 1** (`lib/zatca.ts`): every sale print (A4 tax invoice, browser receipt, ESC/POS thermal receipt as a native QR via `qrLine`) carries the TLV QR — seller name, VAT number, time stamp (UTC ISO 8601), total with VAT, VAT total — when the business has a VAT number. The receipt is titled "Simplified Tax Invoice". **Phase 2 (integration: UBL 2.1 XML, cryptographic stamp, CSID onboarding, reporting / clearance through ZATCA's API) is not built** — a taxpayer in a Phase 2 wave needs it.
- **UAE**: emirate split on the VAT return comes from each location's State. Reverse charge on imports and designated-zone rules are not recorded — add them on the VAT 201 yourself.

Tests: `tests/tax-system.test.ts` (defaults, words, report gating, ZATCA sample QR, ESC/POS QR bytes, VAT boxes), `tests/vat-db.test.ts` (Saudi business end to end), `tests/countries.test.ts` (a new UAE business starts on VAT 5 % / TRN).

### Migration from the current docs
- `products.tax_id` → `tax_category_id`; `document_lines.tax_id` → `tax_category_id`; `documents.tax_id` (order-level tax) → `tax_category_id` applied to (subtotal − discount) through the same engine.
- `tax_rates`/`tax_group_members` removed. UltimatePOS `tax_rates` with `is_tax_group` map to categories + rules (group members → components).

---

## Part 2 — Dynamic invoice / document templates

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
