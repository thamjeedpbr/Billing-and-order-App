# Module — Contacts (Customers & Suppliers)

## Purpose
Single contact model with `kind = customer | supplier | both`, groups, terms, credit limit, ledger, dues, documents & notes. Reference: `ContactController`, `contacts` table.

## Screens
- **/contacts/customers**, **/contacts/suppliers** — DataTable: Code · Name · Business · Mobile · Email · Tax no · Group · Opening balance · Due (red) · Return due · Status · Added on. Filters: group, status, has-due, location (via sales), assigned user. Bulk: export, activate/deactivate, assign to user. KPIs on top: total due, overdue, count.
- **/contacts/new** (side sheet from anywhere, or full page): Type (radio: Individual / Business) · Kind (Customer / Supplier / Both) · Code (auto `CO0001`, editable) · Prefix/First/Last or Business name · Mobile (required, uniqueness warning) · Alt / Landline · Email · Tax no (GSTIN validation) · DOB · Customer group · Price group · Pay term (n days/months) · Credit limit · Opening balance (+ as of date) · Billing address · Shipping address (copy from billing) · Custom fields · Assigned users (if `contact.view_own` model). Save & new / Save.
- **/contacts/[id]** — header (name, kind, group, due chips, credit used bar) + actions (Edit, Pay due, New sale/purchase, **Share statement on WhatsApp** (text+link / PDF; see §Sharing below), Send reminder, Deactivate). Supplier page has the same **Share supplier statement**. Tabs: Overview (info + addresses + KPIs: lifetime sales, purchases, last invoice, avg days to pay) · **Ledger** (date range, opening, rows, running balance, PDF/Excel/WhatsApp) · Sales · Purchases · Payments · Returns · Documents & notes · Stock (supplier: products purchased with qty & value).
- **/contacts/groups** — customer groups: name, discount %, default price group, count of members.
- **/contacts/import** — wizard: upload → map columns → preview + errors → import → result with error rows download.

## Statement (ledger) — customers and suppliers

Modelled on Quikpair's `CustomerStatementService` / `SupplierStatementService` (rules below are theirs unless marked *new*), extended to our document types.

**What a statement is**: for one contact and a date window, an **opening balance carried forward**, then one row per money-affecting event with **debit / credit / running balance**, then totals and closing balance. Positive balance = the contact owes us (customer due); for suppliers the same table is read from the supplier's side (positive = we owe them).

**Rows and their side**
| Event | Customer statement | Supplier statement | Reference / description |
|---|---|---|---|
| Opening balance (contact master, receivable or payable) | debit or credit at `opening_date` | same | "Opening balance" |
| **Sale** invoice (`final` only — drafts/cancelled never appear) | **debit** total | — | INV-…, "Sale: 2.14 kg curry cut, eggs…" (first 3 items + n more) |
| Sales order advance (payment before invoice) | credit (as a payment) | — | PMT-… "Advance on order T-012" |
| **Sale return / credit note** (`final`) | **credit** total | — | CN-…; "— incl. cash refund" note if refunded |
| **Refund paid** to customer (payment out, `is_refund`) | **debit** amount (money left us, cancels the credit note) | — | REF-… |
| **Payment received** (payment in) | **credit** amount | — | PMT-…; a payment allocated to several invoices is **one row** ("Payment received for INV-101, INV-107") — Quikpair's PMT-GROUP |
| Payment reversed / deleted (bounced cheque) | debit | — | "Payment reversed (cheque bounced)" *new* |
| Ledger discount / write-off (`ledger_discount` final) | credit | credit/debit | "Discount allowed" |
| **Purchase** bill (`received`, or `pending` if enabled) | — | **credit** (we owe) | PUR-… |
| **Purchase return / debit note** | — | debit | DN-… |
| **Payment made** to supplier (payment out) | — | debit | PMT-… (grouped) |
| Supplier refund received | — | credit | |
| Contact is **both** customer and supplier | two tabs (Customer / Supplier) or a combined view with a net line — setting `statement.combined_for_both` (default: separate) | | |
| **Wallet** movements (advances held, credits) | **not** in the running balance — shown as a separate "Money held for you: ₹…" line under the totals (Quikpair: folding it in "nets two different obligations into one meaningless figure") | same | |
| Kitchen orders not yet invoiced, quotations, drafts, cancelled docs, POs not received | never | never | |

**Window & carry-forward**: `date_from` / `date_to` (default: last 3 months for exports — Quikpair's guard; UI defaults to this financial year); everything before `date_from` is **folded into one "Opening balance b/f" row** using the same rules, so the numbers are always right whatever the window. `closing_balance` is always the full-dataset balance (equals the contact's due). Type filter (sales / returns / payments / all), sort asc/desc, pagination for the screen, hard cap of rows for PDF/Excel (newest kept, banner "truncated — narrow the dates").

**Consistency rule**: statement closing balance = `contact_balances` view = due shown everywhere. A nightly check flags any contact where they differ (they can't, by construction, because both derive from the same documents/allocations — but we test it).

**Screens**: Contact → **Statement** tab (window presets, type filter, running balance, drill-down to each document/payment, totals, wallet line) → **Export PDF / Excel**, **Print**, **Share on WhatsApp** (§Sharing: text summary + link, or PDF), **Send reminder**. Supplier page identical. Location filter optional (all locations by default).

**Public "magic link" (Quikpair: `/public/customer-statement/{uuid}`, permanent, throttled)**
- Every contact gets a permanent **`public_token`** (ULID, rotatable). The link `/s/c/<token>` opens a **live, read-only statement page** (no login): business name/logo/contact details, the contact's name, window picker (defaults to last 3 months; capped range), the same rows and running balance, **Download PDF**, **Pay now** (UPI intent/QR for the outstanding amount, gateway later), and a WhatsApp button to reply to the business.
- **Scoped/expiring links** also exist (`share_links`): a link that opens a fixed window or expires in N days — used when you don't want a permanent link out (one-off reminder).
- Security: `noindex`, rate-limited per IP and per token (Quikpair throttles these routes), token rotation ("Regenerate link") invalidates the old one, optional **OTP gate** (customer enters last 4 digits of their mobile) per business setting, view log (`share_links.views`, last opened at), business can disable public statements entirely.
- The same magic link is embedded in WhatsApp statement messages, payment reminders and on printed invoices (QR "view your account").
- Supplier magic link identical (`/s/v/<token>`) showing what we owe them and our payments — useful for reconciliation with the supplier's accountant.

**Data**: `contacts.public_token text unique`, `contacts.public_token_rotated_at`, `contacts.opening_balance_type` (`receivable | payable`) alongside `opening_balance`; statement rows are computed (SQL view `contact_statement_rows` unioning documents and payments with sign rules above); `share_links` for scoped links; `statement_views` log.
**Permissions**: `contact.view_ledger`, `contact.share_statement`, `contact.rotate_public_link`, `contact.export_statement`; public page needs none.

## Wallet (money held on the contact's behalf) — idea from Quikpair
Every unallocated payment (advance), credit note from a sales return, supplier debit note, or manual adjustment writes a row to `contact_wallet_transactions (contact_id, type credit|debit, amount, balance_after, source_type/source_id, payment_id, reason, note, created_by, created_at)`. The contact header shows **Wallet balance** next to Due; invoices/purchases offer **"Apply from wallet"** (creates a payment of method `credit` allocated to the document and a wallet debit). Manual adjust needs `contact.wallet_adjust` and a reason. "Held totals" report: total customer advances and supplier credits the business is holding.

## ID proof & documents
Attachments with `kind = id_proof | agreement | other` on the contact (Quikpair customer ID proof images); shown on the Documents tab, permission `contact.view_documents`.

## Rules
- Walk-in customer is `is_default = true`, cannot be deleted.
- Deleting a contact with documents → soft delete only (`deleted_at`), keeps history.
- Due/balance derived (see `contact_balances` view). Opening balance creates an `opening_balance` document.
- `contact.view_own`: user sees contacts in `user_contact_access` or created by them.
- Duplicate mobile warning (not blocking) with link to the existing contact.

## Permissions
`contact.customer.view|create|update|delete`, `contact.supplier.*`, `contact.view_own`, `contact.import`, `contact.export`.

---

## Sharing statements & documents via WhatsApp (part of Contacts)

Every customer and supplier page carries the share actions; the same mechanism serves invoices, POs, receipts and reminders from their own pages.

Idea taken from Quikpair (`StatementWhatsAppShare.vue`, `SupplierWhatsAppShare.vue`, `CustomerPublicStatement.vue`, `MessageTemplates.vue`). Two delivery paths, both supported:

| Path | How | Needs | Use |
|---|---|---|---|
| **Click-to-chat** (`https://wa.me/<phone>?text=…`) | Opens WhatsApp on the user's phone/desktop with a pre-filled message; user taps Send | Nothing (no API, no cost) | Default for all manual sharing from the app |
| **Cloud API** (Meta WhatsApp Business API — your existing coexistence/SaaS work) | Server sends template messages + PDF documents automatically via a Queue job | Approved templates, business number | Auto payment reminders, auto invoice on finalise, bulk statements |

### 1. What can be shared
| Item | From | Content |
|---|---|---|
| **Customer statement** (ledger) | Contact page, receivables list, ageing report | period, opening balance, total debits, total credits, closing balance, **permanent magic link** (`/s/c/<token>`) or scoped link, optional PDF — rows per §Statement |
| **Supplier statement** | Supplier page, payables list | same, from the supplier's perspective (what we owe) |
| Sale invoice / quotation / proforma | Sale page, POS after-sale | number, date, items summary, total, paid, due, public link, PDF |
| Purchase order | PO page | to the supplier |
| Credit note / sales return | Return page | |
| Payment receipt | After payment | amount, method, remaining due |
| Payment reminder | Contact page, dues list, **automatic** (Cloud API) | due amount, oldest invoice, link |
| Production batch sheet, KOT reprint | Production / kitchen | internal staff |
| Rep day sheet (lanes) | Trip end | cash to hand over |
| Greeting / custom | Contact phone icon | free text template |

### 2. Share flow (any item)
1. **Recipient**: phone pre-filled from contact (mobile, with country code selector; default country from business); editable; multiple numbers for a business contact (v1.5).
2. **Send mode**:
   - **Text + link** — message built from the **template** for that item; contains a **public link**. Opens `wa.me`. Works everywhere, instant.
   - **PDF file** — server renders PDF (document template engine → Browser Rendering / client print → R2) → on mobile uses Web Share API (`navigator.share` with the file → user picks WhatsApp); on desktop downloads the PDF and opens `wa.me` with the text so the user attaches it. (Quikpair behaviour.)
   - **Send automatically** (if Cloud API connected) — server sends template + PDF document; delivery status shown.
3. **Preview** of the exact message and (for statements) the summary numbers before sending.
4. **Log**: every share written to `share_logs` (who, to which number, which item, mode, link id) → visible on the document/contact Activity tab.

### 3. Public links
```sql
create table share_links (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  token text not null unique,                      -- ULID / random 22 chars, in the URL
  entity text not null,                            -- 'document' | 'contact_statement' | 'supplier_statement' | 'payment'
  entity_id bigint not null,
  params jsonb not null default '{}',              -- statement: {from, to, location_id}
  expires_at timestamptz,                          -- null = permanent (supplier statement in Quikpair); customer statement default 30 days (setting)
  max_views int, views int not null default 0,
  created_by bigint references users(id), created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index share_links_entity_idx on share_links (entity, entity_id);

create table share_logs (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  entity text not null, entity_id bigint not null,
  channel text not null,                           -- whatsapp_link | whatsapp_file | whatsapp_api | email | sms
  recipient text, template_key text,
  share_link_id bigint references share_links(id),
  provider_message_id text, status text,           -- api: queued | sent | delivered | read | failed
  sent_by bigint references users(id), sent_at timestamptz not null default now()
);
```
Public routes (no login, served by the Worker, rate-limited, `noindex`):
- `/s/[token]` → resolves entity: **invoice view** (HTML + "Download PDF" + "Pay now" UPI QR/intent, later payment gateway) or **statement view** (live ledger for the period, running balance, filters for period within the allowed range, "Download PDF").
- `/s/[token]/pdf` → PDF (cached in R2 per params hash for 1 hour).
- Statement links show **live data** at open time (Quikpair "customer will see the full live statement"), snapshot optional via `params.frozen = true`.
- Settings: link expiry defaults (customer statement 30 days, invoice 90 days, supplier statement permanent), show/hide business bank details & UPI on public pages, revoke link button.

### 4. Message templates (Settings → Messages)
**Built differently (2026-12-31):** see modules/settings.md §Message templates. The table below is the original plan.

Per business, per **template key**, optional per **status/sub-type**, with fallback to a built-in default (Quikpair: blank = default; sub-status blank = fall through to General). Editable text with variable tokens and emoji; preview with a sample record; separate texts per language (v1.5).

| Key | Variables |
|---|---|
| `customer_statement` | `{{customer_name}} {{phone}} {{period}} {{opening_balance}} {{total_charges}} {{total_payments}} {{closing_balance}} {{statement_url}} {{company}}` |
| `supplier_statement` | `{{supplier_name}} {{period}} {{opening_balance}} {{total_purchases}} {{total_paid}} {{closing_balance}} {{statement_url}} {{company}}` |
| `sale_invoice` (sub: pos, invoice, quotation, proforma) | `{{invoice_number}} {{customer_name}} {{date}} {{due_date}} {{items_list}} {{subtotal}} {{discount}} {{tax}} {{total}} {{paid}} {{balance}} {{status}} {{view_url}}` |
| `purchase_order` | `{{po_number}} {{supplier_name}} {{date}} {{items_list}} {{total}} {{view_url}}` |
| `payment_receipt` | `{{customer_name}} {{amount}} {{method}} {{date}} {{balance}} {{view_url}}` |
| `payment_reminder` (sub: gentle, firm, final) | `{{customer_name}} {{balance}} {{oldest_due_date}} {{days_overdue}} {{statement_url}} {{pay_url}}` |
| `greeting` | `{{customer_name}} {{company}}` |
| `production_batch`, `kot_reprint`, `rep_day_sheet` | internal |

Stored in `message_templates (business_id, key, sub_key, language, body, is_active)`; rendering uses the same Liquid engine as document templates (filters `money`, `date`, `list`). Cloud API path additionally maps each key to an **approved Meta template name** + parameter order (`message_templates.provider_template`), because the API only allows pre-approved templates for business-initiated messages.

### 5. Automation (Cloud API only — Queue jobs)
- **Invoice on finalise** (per location setting): send `sale_invoice` + PDF to the customer's WhatsApp.
- **Payment reminders**: daily job → customers with overdue > N days, not reminded in last M days → `payment_reminder` (gentle → firm → final escalation by age); log; opt-out flag per contact (`contacts.whatsapp_opt_out`).
- **Statement on demand / monthly**: send month-end statements to selected customer groups.
- Inbound replies (webhook) → notification to the assigned user; "PAID" replies can open the contact page (no auto-reconciliation in v1).

### 6. Services
`sharing.ts`: createShareLink(entity, id, params, ttl), resolveShareLink(token), buildMessage(key, subKey, vars), waMeUrl(phone, text), renderPdfForShare(entity, id, params) → R2 URL, logShare(...); `whatsapp-api.ts` (Queue consumer): sendTemplate(to, providerTemplate, params, mediaUrl), handleWebhook(event) → update `share_logs.status`.

### 7. Permissions
`share.customer_statement`, `share.supplier_statement`, `share.documents`, `share.reminders_manual`, `settings.messages`, `settings.whatsapp_api`, `share.view_logs`.

### 8. Reference mapping (Quikpair)
Backend (`CustomerController@shareStatement`, `PublicCustomerStatementController`, `PublicSupplierStatementController`, `company_message_templates`): `POST /customers/{id}/statement/share` renders the PDF to `storage/temp/` and returns `pdf_url` + `statement_summary {opening_balance, closing_balance, total_debit, total_credit}` (the temp file is what expires — the frontend countdown refers to it) → `renderPdfForShare` (R2, 1-hour cached) + summary; `/public/customer-statement/{uuid}` and `/public/supplier-statement/{uuid}` (+`/pdf`) are addressed by the **contact's permanent UUID**, live data, period via query params, throttled → we use `share_links` tokens instead so a link can be scoped to a period, expire, be revoked, and be counted, while a permanent per-contact link stays possible (`expires_at = null`); `company_message_templates (company_id, type, status, template)` with blank = built-in default and sub-status falling through to `general` → `message_templates (business_id, key, sub_key, language, body)` with the same fallback; `wa.me` text mode / `navigator.share` file mode → same two modes; also kept: statement export to Excel (`/statement/export/excel`). New here: share logs, Cloud API automation, revoke/expiry settings, reminders escalation, opt-out.
