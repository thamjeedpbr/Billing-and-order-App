# Module — Repair (service jobs for phones, laptops, electronics)

Optional module **`repair`**: switch it on in `businesses.enabled_modules.repair`. A plan must allow it (doc 19, plan templates in doc 25 §3).

**Source.** Quikpair `Repair*` models, `RepairController`, `RepairObserver`, `TrackRepairController`, `Reports/RepairReportController`, and the frontend pages `src/pages/repairs/*`. That design is improved here and tied into our documents, stock and wallet. Doc 25 §7 lists the Quikpair bugs we avoid.

**Build status (2026-11-12, v2).** Built: everything in Features 1–9 and 11 except the items below. Edit job (`/repairs/[id]/edit`, customer change only before an advance), delete a fresh job, before/after photos (shared `attachments`, also picked on New job and uploaded after save), warranty re-entry modal (labour / parts pricing from settings), estimate approval by staff **and by the customer on the tracking link** (only for the amount the page showed), technician board `/repairs/board` (drag or arrows, technician filter; live through `services/repair-live.ts` — Realtime broadcast per location, SSE on desktop, 30 s poll without a live channel; the list re-renders on the same ping), device sticker `/repairs/[id]/sticker` (QR of the job no; on the shop's label template, or the fixed 38×25 … 58×40 mm layout), editable status names, WhatsApp message templates per event (offered after Ready / Deliver / Close, logged on the timeline), reports in the Reports hub under Repairs, on `/reports/<slug>` (was `/repairs/reports`, redirects; CSV + print), dashboard card `components/dashboard/widgets/RepairWidget.tsx`, best-effort rate limit on `/t/[token]` (`lib/rate-limit.ts`). WhatsApp Cloud API auto-messages (Settings › Messaging, `services/whatsapp.ts`: received / approval / ready / delivered; the click-to-chat prompt is skipped for an event that is sent automatically). **Not built:** technician commission (§10 — the commissions module has no service yet), row actions on the list, adding a device to an existing batch, photos on status events, POS "New job" shortcut.

## Concepts

| Term | Meaning |
|---|---|
| **Job** | One device handed in for repair. On the tablet and in the UI we call it a "Job", never a ticket. It has a number from `nextNumber('repair')` (`JOB-{fyy}-{seq}`). |
| **Batch** | Several devices from one customer handed in at the same time. They share a `batch_no`, get one job card, and one message to the customer. Each device is still its own job. |
| **Technician** | The user assigned to the job (`technician_id`). The seeded **Technician** role sees only its own jobs. |
| **Job bill** | A **draft `sale` document** (`sub_type = 'repair'`), created with the job. Parts and labour are its lines. It is finalised (Bill) on delivery. |
| **Advance** | Money taken before the work. It is a normal receipt kept in the customer's **wallet**, then applied to the job bill. |
| **Re-entry** | The device comes back under warranty. A new job is made, linked by `reopened_from_job_id`. A closed job is never moved back. |
| **Internal job** | A job for the shop itself (contact = the business's own "Own shop" contact). Used devices uses it to refurbish phones (modules/used-devices.md). The job's cost goes onto the device, and nothing is billed. |

## Statuses

```
received ─► diagnosing ─► waiting_approval ─► waiting_parts ─► in_progress ─► ready ─► delivered
    │            │               │                 │               │           │
    └────────────┴───────────────┴─────────────────┴───────────────┴───────────┴──► cancelled
                                                                               └──► returned_unrepaired
```

- The allowed moves are one map in `services/repair.ts` (`REPAIR_TRANSITIONS`). Staff may skip forward steps (received → in_progress is fine). Moving back is allowed only among the open statuses (for example, ready → in_progress).
- **Closed (read-only):** `delivered`, `cancelled`, `returned_unrepaired`. A delivered job's bill can still be corrected with **Edit bill** (below) while the edit window is open; after that, with a sales return on the job bill.
- Every change writes `repair_status_events` (from, to, user, note, photos, at).
- `ready` sets `ready_at`. `delivered` sets `delivered_at` and `delivered_by`.
- **Statuses the business can rename:** the labels are editable in Settings › Repair. The keys stay fixed, because reports and messages depend on them.

## Features

1. **New job** (EditorLayout, F2 on the repairs list; also "New job" on the POS more-menu):
   - **Customer:** F4 picks one, or adds a customer quickly with name and mobile.
   - **Device:**
     - Scan or type the IMEI or serial. If we sold that serial, it fills in the product, sale date and **warranty until** (from `product_serials.warranty_until`), with a "Warranty" badge.
     - Otherwise staff type a brand and model. Each is one field that opens its list on a click and suggests as you type, from Repairs › Repair prices and, when typing freely, from earlier jobs.
     - Settings › Repair › "Brand and model on a job" (`settings.repair.brandModel`): **Type freely** (`free`, the default) or **Pick from the list only** (`list`). With `list` the server refuses other names (`jobBrandModel`, on New job, Edit and add to batch) and saves the list's spelling; empty is allowed, and an item known from an earlier job (same customer or same number) keeps its names. "+ Add" in the field needs `product.brands.manage`.
     - Colour, and an optional product from the catalogue.
   - **Several items:** "+ Add another item" adds a card, "Copy this item" repeats the kind, make and fault (never the numbers, lock, photos or warranty). The open card is the one being worked on; the others fold to one line. All of them share one batch (50 at most, `BATCH_MAX`). "Import items from Excel" adds them from a file (§Import from Excel).
   - **Item card** (laid out like Quikpair's New Repair): kind; brand, model, number (scan), colour; what's wrong; description; "+ Additional information" folded, with how many are filled (the kind's own fields, second number, handed in with, not handed in, risks, lock, condition, priority, staff note); photos (choose files / take photo); warranty and estimated cost; technician and promised date.
   - **Technician and date:** "Same for all items", or "Each item its own" (`devices[].technicianId`, `devices[].promisedAt`).
   - **Side panel:** customer (F4), the items (click one to open it, "+ Add item" = F2), estimated total, shop, updates, signature, advance. Create stays off until a customer is picked.
   - **What's wrong:** one field; its list opens on a click and narrows as you type; each pick is a tag in it, and anything else typed is kept. The list is seeded per shop type (Display, Battery, Charging port, Water damage, Software, Camera, Speaker/Mic, Back glass, Other) and editable in settings. A description box beside them.
   - **Handed in with:** the same kind of field (SIM tray, Cover, Charger, Memory card, Box). Also **risks** the customer accepts (data loss, display may not survive, already opened elsewhere).
   - **Condition checklist:** a few yes/no questions from settings (screen cracked, back cracked, powers on, touch works).
   - **Lock:** none, PIN, password or pattern (3×3 grid). It is **stored encrypted** and shown only with `repair.view_lock`. It is never printed and never shown on the tracking page.
   - **Estimate, promised date and time, technician:** the technician defaults to the user if they have the Technician role, otherwise to nobody.
   - **Photos:** camera on the tablet or phone. They are saved as `attachments` with `kind = 'repair_in'`.
   - **Advance:** the amount and a method. On save this writes a receipt to the wallet and links it to the job.
   - **Buttons:** Save & print job card (Ctrl+S) · Save · Cancel (Esc).
2. **Job page** (RecordHeader):
   - **Header:** job no, status pill, customer and phone, device, IMEI, technician, promised date (red when overdue), and a Warranty badge.
   - **Next actions:** buttons for the moves allowed from the current status. For example, from in_progress: **Ready**, Waiting for parts, Cancel. **Deliver** opens the billing modal.
   - **Parts & labour grid:** the lines of the draft job bill.
     - **Part:** search a product. If it is serialised, pick its serial. Adding it issues stock right away (see Money & stock). The part's cost is shown only with `repair.view_part_cost`.
     - **Labour:** search a *service* product (non-stock, for example "Display fitting charge"), or type a free description with a price. A free line becomes a line on the shop's generic "Repair service" product.
     - **Remove:** gives the stock back and asks for a reason once the job is in `ready`.
   - **Money panel:** estimate · bill total · advance (wallet applied) · due. Plus **Take advance** at any open status.
   - **Approval:** if the bill goes above the estimate by more than the setting (default 10 %), the job moves to `waiting_approval`. Staff can then send a WhatsApp with the new amount, and mark it **Customer approved** (logged with who and when).
   - **Timeline:** status events, payments, messages sent and parts added or removed.
   - **Photos:** before and after.
   - **Print:** job card (A4 or 80 mm), device sticker, delivery receipt (the sale receipt). A shop can print the card and the sticker on its own layout (§Print layouts). The sticker prints on the shop's label template chosen in Settings › Labels › Other labels (sheet or roll, or straight to a TSPL / ZPL label printer — products.md §Labels › Other labels): job no. with its QR on the left, customer and the mobile's last 4 digits, device, problem, received / promised date; one per device of the batch. With no templates (or "Built-in layout") it keeps the fixed layout sized by Settings › Repair (`?size=`).
   - **Share:** WhatsApp click-to-chat with the tracking link (message templates per status).
3. **Deliver** (modal, Bill):
   - It shows the lines, discount, the advance applied from the wallet, the balance, and the payment methods (as on the POS pay modal).
   - **On confirm, in one transaction:** finalise the job bill (`sale`, now numbered `INV-`), apply the wallet advance, record the payment or leave the bill on credit (with `sale.credit_sale`), set the job to `delivered`, and set `warranty_until` from the repair warranty setting (default 30 days, editable per job).
   - The receipt prints. The "delivered" WhatsApp opens if the setting is on.
   - **After delivery — Edit bill** (2026-12-31; `editBill`, button on the delivered job, also reached from the bill's own page):
     - Changes parts, outside parts, labour, qty, prices, line discounts and the job discount. The bill keeps its number and date, the job stays delivered. Stock, part costs, commission and loyalty points follow; a part's warranty date is kept.
     - It is the normal edit of a billed invoice (`editFinalSaleTx`), so the same limits hold: `sale.update`, the days in Settings › Business "Edit / delete bills for (days)" (0 = off), no return or refund (credit note) on the bill, not a signed e-invoice / IRN / e-way bill, not a closed month. The line rights of an open job hold too (`repair.add_parts`, `.remove_parts`, `.edit_price`, `.discount`).
     - New total higher: collect the rest or leave it due (`sale.credit_sale`). Lower than what was paid: keep the difference as the customer's advance, or give it back now (`payment.refund`).
     - A wrong payment method, account or amount: **Fix** next to the payment in Money (modules/payments.md §Fix payment).
     - The timeline shows the old and new total, each change and the reason. When the bill is locked, the job page says why.
4. **Cancel / Return unrepaired:**
   - A reason is required. All parts are reversed.
   - An optional **inspection charge** (setting: default amount, can be changed) is billed as a small sale. Without it, no bill is made and the draft is cancelled.
   - Any advance left stays in the wallet. Staff can refund it from the modal (`payment.refund`).
5. **Re-entry under warranty:**
   - "Came back" on a delivered job (or an IMEI scan on New job finds a recent job) creates a new job linked to the old one, with "Warranty" ticked when the old job's `warranty_until` has not passed.
   - Labour on a warranty job defaults to 0, and parts default to cost or 0 (setting).
6. **Repairs list** (PageHeader + Toolbar + InfiniteTable):
   - **Tabs with counts:** All · In shop (all open statuses, the first view) · Waiting for parts · Ready · Overdue (promised date passed and not ready) · Delivered · Cancelled · Follow up. Payment tabs beside them: All · Due · Partial · Paid.
   - **Search bar** with Scan and Filters (technician, dates, payment, warranty, resolved, item, problem, customer, shop). **Columns:** Job (date, status, marks) · Customer · Item (number, problems) · Technician (promised) · Amount (discount, due, paid) · actions.
   - **Filters:** technician, status, received or delivered date range, payment due, warranty, location.
   - **Search (F3):** job no, batch no, IMEI, customer name or mobile.
   - **Columns:** job no, date, customer, device, problem, technician, status, promised, total, due.
   - **Row actions:** Open, Print card, Ready, Deliver, WhatsApp.
7. **Technician board** (`/repairs/board`):
   - One column per open status, with cards showing job no, device, problem, promised date and age. Dragging a card between columns changes the status (with the same checks as the buttons).
   - "My jobs" for users with `repair.view_assigned_only`. Live updates come from Supabase Realtime on `repair_jobs`.
8. **Public tracking page** `/t/[token]` (`src/app/(print)`, public, skipped by the auth proxy like `/s/[token]`):
   - **Shows:** the shop's name, logo and phone; job no, device, status with a progress bar, promised date, bill total, paid and due; and a "Ready" banner.
   - **Never shows:** the lock, notes, the cost of parts, the technician's internals, or other jobs.
   - `public_token` is a 22-character random value. The page sends no-index headers, and requests are rate-limited.
   - The QR code on the job card is generated **in our code** (no outside QR service).
   - The token can be rotated with `repair.share`.
9. **Messages** (message templates, click-to-chat now, WhatsApp Cloud API later through `enqueue()`):
   - **Events:** `repair.received`, `repair.estimate`, `repair.waiting_approval`, `repair.ready`, `repair.delivered`, `repair.cancelled`.
   - **Variables:** `{customer}`, `{job_no}`, `{device}`, `{status}`, `{total}`, `{due}`, `{promised}`, `{track_link}`, `{shop}`, `{shop_phone}`.
   - A batch sends **one** message that lists its devices.
   - The wording is edited in Settings › Message templates (modules/settings.md); saving Settings › Repair leaves it alone.
   - Each event has an **Auto** switch in settings. When it is on and the Cloud API is set up, the message is queued. Otherwise a "Send on WhatsApp" button appears after the action.
10. **Technician commission:** uses the commissions module (modules/commissions.md), with a rule whose `module = 'repair'`.
    - **Basis:** `labour` (Σ service lines), `bill_total`, `profit` (bill − part cost), or `paid`.
    - It is earned on **delivered** (`earned_at = delivered_at`) and attributed to `technician_id` as it was **at delivery**.
    - Snapshot plus signed delta when a return later reduces the bill.
11. **Settings › Repair** (`repair.settings`):
    - problem, accessory and risk chips;
    - condition checklist;
    - status labels;
    - default warranty days;
    - the estimate-overrun % that triggers approval;
    - inspection charge;
    - warranty-job pricing (labour 0, parts at cost or 0);
    - job card terms and after-repair terms (two text blocks, shown on the job card or the receipt);
    - auto-message switches;
    - the "Repair service" product used for free-text labour.

## Import from Excel

Two places, one reader (`lib/repair-import-shape.ts`, pure). One row = one item. `.xlsx` or CSV, 500 rows at most. Both need `repair.create`.

- **New job › Import items from Excel:** the customer and everything else is filled in by hand; the file brings only the items (kind, brand, model, numbers, colour, what's wrong, description, handed in with, estimate, staff note). They land on the form as normal items and nothing is saved until Create.
- **Repair jobs › Import** (`/repairs/import`): many customers in one file, with customer name, country code and mobile as well.
  - **Customer:** found by mobile number (`customersByMobile`). Without a country code the number belongs to the business's country; a code can be written as +971, 971, AE or UAE. A number nobody has is a **new customer** (needs `contact.customer.create`). Another customer can be picked for any of them, and a missing name typed in. A row with no name and no mobile belongs to the customer above it.
  - **Several items of one customer** become one batch, or separate jobs when "Keep a customer's items together" is unticked. More than 50 are split into batches of 50.
  - **Saving:** one customer at a time, each all or nothing. One that fails is shown with the reason and can be sent again; the saved ones are not sent twice.
- **Columns** are matched by their headings (many usual names, and the shop's own number label); "Match columns" changes them. "Download ready-made Excel" has the headings, example rows (never imported) and a sheet with the kinds of item and problems.
- **Checks before saving:** the same number twice in the file, an unknown kind of item, an amount that isn't one, a long number Excel shortened (3.56E+14), and a brand or model off the list when Settings says "Pick from the list only". An item that is in the shop already is unticked, with its job number.
- The charges of Repair prices, the warranty check and WhatsApp updates work as on New job. Lock codes, photos, advance, technician and promised date are not in the file.
- With the AI connector: `contacts.create`, then `repairs.create` with up to 50 devices.

## Money & stock rules

- **The job bill is a draft `sale`.** It keeps no tax, price or totals logic of its own. Everything runs through the normal line and total services (docs/06 §1–3).
  - The draft gets its INV number only when it is finalised.
  - Drafts are hidden from sales lists by `sub_type = 'repair'`, and shown on the job.
- **Parts leave stock when they are added to the job.** `issueStock` runs in the same transaction as the line insert, against the job's location. FIFO cost is used, or the serial's cost for serialised parts.
  - Removing a part runs `reverseDocumentStock` for that line only.
  - The stock ledger reference is the job bill document, so stock history shows "Repair JOB-…".
  - The draft job bill is the **one exception** to "drafts move no stock". It is flagged `documents.stock_on_draft = true`. The cancel and delete paths already reverse stock by document.
- **Advance:**
  - Saved as an unallocated receipt in `payments` with `ref_type = 'repair_job'`, `ref_id` = the job. That is all the wallet is (the contact's unallocated payments, `walletBalance`), so it shows in the customer's wallet at once.
  - On Deliver, "Apply from wallet" allocates up to the bill total.
  - Advance is allowed before any price is entered (unlike Quikpair).
- **Delivery** is the only step that makes revenue. A job that is never delivered has its parts on the balance sheet as "work in progress". The report *Open jobs value* shows parts issued to open jobs.
- **Part cost on internal jobs** (refurbish): on Deliver, an internal job is not billed. Instead the total part cost plus any labour cost entered is **added to the device serial's cost** (modules/used-devices.md §Refurbish), and the draft is closed with status `internal`.
- **Credit sale:** the job can be delivered on credit when the user has `sale.credit_sale` and the customer is within their credit limit (same rules as any sale).

## Permissions (`repair.*`)

All keys use the `repair.` prefix so the module gate covers them (the same rule as `lanes.*`).

| Key | What it allows |
|---|---|
| `repair.view_all` | See every job at the user's locations |
| `repair.view_own` | See jobs the user created |
| `repair.view_assigned_only` | **Restriction:** list, board and job pages show only jobs where the user is the technician. Not granted to Manager. |
| `repair.create` | New job, add a device to a batch |
| `repair.update` | Edit the details of an open job (device, problems, promised date, estimate) |
| `repair.delete` (dangerous) | Delete a job that has no parts, no payments and is in `received` |
| `repair.change_status` | Move between open statuses |
| `repair.assign_technician` | Set or change the technician |
| `repair.transfer` | Send jobs to another branch, also one the user doesn't work at (given to everyone who had `repair.update`) |
| `repair.add_parts` · `repair.remove_parts` | Parts and labour lines |
| `repair.edit_price` | Change a line price away from the product price |
| `repair.view_part_cost` | See part cost and profit |
| `repair.view_lock` | See the PIN, password or pattern |
| `repair.approve_estimate` | Mark the customer as having approved a higher estimate |
| `repair.deliver` | Deliver and bill |
| `repair.cancel` (dangerous) | Cancel or return unrepaired |
| `repair.reopen` | Create a warranty re-entry |
| `repair.print` · `repair.share` | Print the job card or sticker; WhatsApp and the tracking link (rotate the token) |
| `repair.board` | Technician board |
| `repair.settings` | Settings › Repair |
| `repair.report.own` · `repair.report.all` | Repair reports scoped to the user's own jobs, or all jobs |
| `repair.prices.open` | Open Repair prices |
| `repair.prices.see` · `repair.prices.see_groups` | See the prices; see the price groups' prices. Staff without them still get the charges of the one customer and model on a job |
| `repair.prices.change` | Change prices |
| `repair.prices.download` · `repair.prices.upload` | Excel; an upload also needs the permission of each change it makes |
| `repair.models.add` · `.rename` · `.remove` | Brands and models |
| `repair.models.ready_list` | Add devices from online |
| `repair.charge_types.manage` | Add, rename and remove charges |
| `dashboard.widget.repair` | Dashboard widget |

**Default roles:**
- **Technician** (new): view_assigned_only, change_status, add_parts, remove_parts, view_lock, board, print, report.own.
- **Cashier:** create, view_own, deliver, print, share.
- **Manager:** everything except delete and view_assigned_only.

## Reports (`lib/reports/defs/repair-*.ts`, group "Repair")

| Report | Rows / figures |
|---|---|
| Repairs by IMEI (`repair-items`, 2026-12-31) | One row per item, grouped by branch: received, IMEI, engineer, status, work done, parts used, ready, delivered, days to repair (calendar days, received → ready), part cost (`repair.view_part_cost`), invoice and its amount. The period is by date received, ready or delivered. Also the company job card ref. (when the box is on) and the comment |
| Repair time by branch (`repair-time`, 2026-12-31) | Per branch: items completed, how many within each of the two target times, later, average days. See *Repair time targets* |
| Jobs summary | Counts by status, received / delivered in the period, average turnaround (received → delivered), overdue now |
| Technician performance | Per technician: jobs delivered, average turnaround, labour, part profit, re-entries (warranty returns) |
| Repair profit | Per delivered job: labour, parts revenue, part cost, profit, margin |
| Parts used | By product: qty used in repairs, cost, billed |
| Open jobs value | Parts issued to jobs not yet delivered (work in progress) |
| Advances held | Customers' repair advances still in the wallet, with job and age |
| Re-entry rate | Warranty re-entries ÷ delivered, by technician and problem |

Repair bills are normal sales, so they already appear in Sales, GST, Day book, P&L and the customer ledger. A report filter "Sale type = Repair" (`sub_type`) splits them out.

## Dashboard widgets

- Jobs in shop
- Ready to deliver (with phone numbers to call)
- Overdue
- Today's received / delivered
- Repair revenue this month

## Data model

```sql
create table repair_jobs (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  job_no text not null,
  batch_no text,                                   -- shared by devices handed in together
  contact_id bigint not null references contacts(id),
  is_internal boolean not null default false,      -- refurbish job for the shop's own device
  -- device
  product_id bigint references products(id),       -- model from the catalogue (optional)
  serial_id bigint references product_serials(id), -- set when we know the unit (sold by us / used device)
  imei text, imei_2 text, brand text, model text, colour text,
  -- intake
  problems text[] not null default '{}',
  description text,
  accessories_in text[] not null default '{}',
  risks text[] not null default '{}',
  condition jsonb not null default '{}'::jsonb,    -- {question_key: true|false|null}
  lock_type text not null default 'none',          -- none | pin | password | pattern
  lock_secret bytea,                               -- pgp_sym_encrypt(secret, app key); never selected by list queries
  estimate numeric(18,4),
  promised_at timestamptz,
  technician_id bigint references users(id),
  -- state
  status text not null default 'received',
  ready_at timestamptz, delivered_at timestamptz, delivered_by bigint references users(id),
  approved_at timestamptz, approved_by bigint references users(id),
  cancel_reason text,
  warranty_until date,
  is_warranty boolean not null default false,
  reopened_from_job_id bigint references repair_jobs(id),
  -- links
  sale_document_id bigint references documents(id),  -- the draft → final job bill
  public_token text not null unique,
  created_by bigint not null references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz, deleted_at timestamptz,
  constraint repair_status_chk check (status in ('received','diagnosing','waiting_approval','waiting_parts','in_progress','ready','delivered','cancelled','returned_unrepaired')),
  constraint repair_lock_chk check (lock_type in ('none','pin','password','pattern'))
);
create unique index repair_jobs_no_uq on repair_jobs (business_id, job_no);
create index repair_jobs_open_idx on repair_jobs (business_id, location_id, status) where deleted_at is null;
create index repair_jobs_imei_idx on repair_jobs (business_id, imei);
create index repair_jobs_tech_idx on repair_jobs (business_id, technician_id, status);

create table repair_status_events (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  job_id bigint not null references repair_jobs(id) on delete cascade,
  from_status text, to_status text not null,
  note text,
  user_id bigint references users(id),
  at timestamptz not null default now()
);   -- photos: attachments(entity='repair_status_event')

create table repair_settings_lists (               -- chips and checklist, per business
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  list text not null,                               -- problem | accessory | risk | condition
  key text not null, label text not null,
  sort_order int not null default 0, is_active boolean not null default true,
  unique (business_id, list, key)
);
```

- **Documents:** `documents.sub_type = 'repair' | 'repair_inspection'`; new column `documents.stock_on_draft boolean not null default false`. A link back to the job is read through `repair_jobs.sale_document_id`.
- **Payments:** `payments.ref_type = 'repair_job'`, `ref_id` (new columns shared with rental, see modules/rental.md §Data model). No wallet table: the advance is an unallocated payment.
- **Attachments:** rows in the new `attachments` table (doc 25 M0) with `entity = 'repair_job'` or `'repair_status_event'` and `kind` `repair_in`, `repair_out` or `repair_status`.
- **Number sequence:** `repair` → `JOB-{fyy}-{seq}`, seeded when the module is switched on.
- **Settings:** `businesses.settings.repair` (jsonb) holds the switches and defaults. Chips live in `repair_settings_lists`.

## Services & actions

- **`services/repair.ts`:**
  - `createJobs(input)`: a batch of one or more devices. It creates the jobs, their draft bills and the advance.
  - `updateJob`
  - `changeStatus(jobId, to, note)`
  - `addLine(jobId, line)` / `removeLine(jobId, lineId, reason)`: stock in the same transaction.
  - `takeAdvance(jobId, amount, method)`
  - `deliver(jobId, payment)`
  - `editBill(jobId, lines, removed, add, discount, payments, giveBack?)` (and `previewBillEdit`, which saves nothing)
  - `cancel(jobId, reason, inspectionCharge?)`
  - `reopen(jobId)`
  - `rotateToken(jobId)`
  - `revealLock(jobId)`: audited.
- **`services/repair-settings.ts`:** the chip lists.
- **Actions:** `src/app/(app)/repairs/actions.ts`. `repairsPage` lives in `list-actions.ts`.
- **Every service function:**
  - takes `businessId` and `userId` explicitly;
  - runs in one transaction;
  - looks up the job with `business_id` **and** the location access check;
  - checks the transition map;
  - throws `AppError` for anything a user can fix.

## Quikpair parity additions (2026-11)

- **Discounts** (`repair.discount`): each part / labour / outside line can carry a discount (amount off each unit, or %), and the job carries a job discount (amount or %, `repair_jobs.discount_type / discount_value`). The job discount is set from the Money panel ("Discount") or as the first step of Deliver. On the bill: line discounts sit on the lines, the job discount is the bill's header discount (it lowers the taxable value like any bill discount). Job page, job card and the tracking page show before-discount / discount / total. The repair profit report takes the job discount off labour and parts revenue.
- **Outside part**: a part bought from another shop for one job — any name, selling price and purchase cost. Billed on the "Repair service" product like labour (no stock move); the cost lives in `repair_line_costs` (one row per bill line, rewritten after every save of the draft because its lines are rewritten). Counts as parts revenue and cost in the profit, parts-used, open-value and technician reports; the cost is hidden without `repair.view_part_cost` (entering it is allowed; changing it later needs the key). On an internal (refurbish) job its cost, not its price, goes onto the phone.
- **Batches**: "Apply to all…" moves every device of the batch that can make the move and lists the skipped ones with the reason (closed, already there, not allowed, not your job). "+ Device" adds a new device to the batch (a single job becomes a batch numbered after itself); "Link a job" brings in another open job of the same customer that is in no batch — its advance joins the shared pool. "Remove this job": the job's unused advance stays with the batch (re-pointed to the first other open job) unless "Take it with this job" is picked; a batch left with one job is disbanded. The batch panel shows each job's total / paid / pending and the shared advance.
- **Deliver whole batch**: the payment is taken once as a batch advance (on the first ready job), then each ready job is delivered the normal way, paying from the shared advance (wallet). Paying more than the ready jobs' due is refused; less leaves the rest due on the last bills (credit rules as for any Deliver). The customer's points can pay part of it (modules/loyalty.md §6a).
- **WhatsApp**: new auto events — estimate given (first estimate, at intake or edit), work started, waiting for parts, cancelled / returned unrepaired, and a general one for other moves (diagnosing) — each with its on/off and template in Settings › Messaging. Work started / waiting for parts / general may send again on a later move (keyed per status event); the others once per job. **Opt-in**: "Send updates on WhatsApp" at intake (default on, `repair_jobs.wa_updates`, editable on the job); auto-messages go only to opted-in jobs. Click-to-chat texts added for work started, waiting for parts and a general update.
- **Intake**: hand-typed customer warranty (`intake_warranty`, note, expiry; shown on the job and the card); typed chips for problems / accessories / risks — saved into Settings › Repair with `repair.settings`, otherwise kept on the job only; a 3×3 pattern-lock grid that stores the same "1-5-9-6" text; a backdated "Received on" (`repair.backdate`, not in the future, at most a year back).
- **List filters** (URL): received from / to (shop days), Payment due, problem, customer, shop. The contact page shows the customer's latest repair jobs (`components/repairs/CustomerRepairs.tsx`).
- **A4 job card** ends with a tear-off customer slip (job / batch no, devices, dates, estimate and advance, tracking QR).
- Tests: `tests/repair-parity.test.ts`.

## Warranty, refunds and screen gaps (round 2, 2026-11)

- **Deliver → warranty step** (single job and Deliver whole batch): chips No warranty / 1 week / 1 month / 3 months / 6 months / 1 year or a date, prefilled from Settings › Repair; a note built from the saved terms (`warrantyTerms`) or typed (`repair_jobs.warranty_note`). The screen sends `warrantyDays` (0 = none, empty = the Settings default) or `warrantyUntil`; a date before the hand-back day or more than 10 years out is refused. Also at Deliver: Issue fixed / Not fixed, "Handed back earlier" (`repair.backdate`), and what to print (receipt with warranty / bill / nothing → "Deliver & print").
- **Part warranty**: each part / outside part line carries warranty days (`repair_line_warranties`, one row per bill line, rewritten with the draft like `repair_line_costs`). A stock part defaults to its product's warranty (`products.warranty_id` → `warranties`); the last day is set at delivery. A part still covered makes a returning device a warranty job even after the job's own warranty ended.
- **Change warranty** on a delivered job (`repair.edit_warranty`): last day, note and each part's last day; audit log `warranty_changed` and a timeline line.
- **Warranty claims** (`repair_warranty_claims`, migration 0121; `services/repair-claims.ts` reads, `claimWarranty` / `removeClaim` in `repair.ts` write):
  - A delivered job under warranty (its own or a part's) has **Claim warranty** (`repair.reopen`): the date (before today only with `repair.backdate`, never before delivery, and the warranty must run on that day), what is wrong, then *Fixed now* (what was done) or *Keep it for repair* (makes the linked warranty job, as Came back does). It can be claimed any number of times.
  - A job that came back under warranty without a claim row (Came back, New job, and all jobs from before 0121) counts as a claim too, so nothing is written twice and old history shows.
  - The job page lists every claim of the item across its linked jobs. The Jobs list shows "Warranty claimed N times" with the filter "Delivered — warranty claimed"; New job shows it beside "Been in before".
  - **Remove** (`repair.edit_warranty`, reason needed) is for a claim fixed on the spot. A claim with a job goes when that job is deleted. Both are in the audit log and on the timeline.
  - Report: Warranty claims › Claim history, by claim date.
  - AI connector: `repairs.claim_warranty` records a claim (docs/26); removing one stays in the app.
- **Taking a fitted part back** (`takeBackPart`, `repair.remove_parts`): a warranty job, and a delivered job with a claim, list the stock parts billed on the item's earlier jobs ("Parts fitted before"). Take back asks the serial number / quantity and **Good — back to stock** or **Defective — write off**. Good = a stock adjustment in at the cost the part left at; defective = the same, then a write-off (reason "Returned – not resalable"). No new table: the adjustment line's `source_line_id` is the sold line, so cancelling the adjustment in Inventory undoes it. The old bill's money is untouched; that bill can't then be edited or cancelled, and a sales return can't bring the same unit back again.
- **Not covered by warranty** (`notCovered` on a new line): on a warranty job, a stock part or labour ticked this way takes the normal price instead of the warranty price. It only sets the price; nothing is stored on the line. Outside parts are priced by hand anyway.
- **Removing a part from an open job** asks the same: good (it never left stock) or defective (written off by a stock adjustment).
- **Delivery receipt / warranty card** `(print)/repairs/[id]/receipt` (A4, `?format=80`, `?batch=1` = one receipt for the batch's delivered jobs): shop, job, device and IMEI, work done, parts with serials (Settings "Show parts on receipt"), amounts, discount, payment list, the WARRANTY box (from / till / note / part warranties), after-repair terms and the tracking QR. The job card shows a warranty box with the after-repair terms once delivered. A repair bill (80 mm and A4) prints "Repair job R-… · Repair warranty till …" (`repairBillNote`).
- **Tracking page** after delivery is the warranty card: "Under warranty: N days left" / "Warranty ended N days ago", what it covers, part warranties, terms, "Claim warranty" (WhatsApp to the shop with the job no) and "Issue resolved" / "Not resolved".
- **One warranty check at intake** (`warrantyCase`): repaired by us and still covered (job or part) → a repair-warranty job; else a phone we sold still under its product warranty → a product-warranty job (`warranty_kind = 'product'`) priced by Settings › Repair "Phone warranty claims" (defaults to the repair-warranty rule); else neither. Staff can untick "Warranty job". "Came back" works from delivered, returned and cancelled jobs, and from New job by picking the earlier job under the IMEI (device, problems and the lock are copied).
- **List**: warranty select (claims / delivered and under warranty / ending in 7 days / customer's own), resolved filter, "Follow up" tab (closed not resolved, not come back yet), paid / part paid / refunded mark, batch mark, row menu (Open, Take advance, Change status, Job card, Delivery receipt, Edit, Delete — each permission-gated).
- **Status dialog**: every move opens a short dialog (note, photos, at Ready: fixed or not and a past time with `repair.backdate`); Enter confirms. Batch "Apply to all" has the same fields. `repair_jobs.is_resolved` is null until Ready / Deliver / Return / Cancel set it; leaving Ready clears it.
- **Refund** (`payment.refund`): capped at what may go back — the unused advance before delivery (settle-post `refundContactTx`), plus what was paid on the final bill after delivery (a money-only credit note on the bill, paid out at once, `moneyReturnTx`, commission re-synced). Refund payments are tagged `ref_type = 'repair_job'`; the job shows "Refunded" / "Part refunded" and the payment history (date, amount, method, who, note).
- **Customer block**: business name, alternate mobile, address, "Edit customer". New job: brand / model suggestions from earlier jobs.
- **Reports**: Warranty claims (labour given free, parts at cost; per job / technician / part), Warranty expiring (7 / 30 / 90 days, job and part warranties), Daily trend, Open jobs ageing (0-7 / 8-14 / 15-30 / 30+).
- **WhatsApp**: placeholders `{warranty_until}` `{warranty_note}` (`{warranty_line}` kept); optional auto-message "Repair warranty ending" (`repair_warranty_ending`, off by default, opted-in jobs only) queued by the daily `repair_daily` light job, `warrantyNudgeDays` before the end.
- **Public lookup** `/t`: job number + last 4 digits of the mobile → that job's tracking page; never a list, never by mobile alone; rate-limited per address; one generic "No job found". On a shop's subdomain only that shop's jobs.
- Tests: `tests/repair-warranty.test.ts`.

## Round 4 and extras (docs/30 §2, 2026-11-27)

- **Device type** (`repair_jobs.device_type`, the used-devices types): the intake chips (problems / accessories) follow the type (Settings › Repair › chips per type, else the shop's lists); the job shows the type's icon.
- **Not handed in** (`missing_items`): chips at intake / edit, printed bold on the job card.
- **Priority** (`priority`: normal / urgent / express, `repair.set_priority`): each has hours in Settings › Repair › Priority that set the promised time at intake; express may carry a charge note. Board and lists sort urgent first; overdue shows red.
- **Brought in by** (`commission_agent_id`, commissions module on, agent mode not "logged-in user"): copied to the bill's commission agent at Deliver.
- **QC check** (`qc` jsonb; Settings › Repair › QC: on, required before Ready, second user, the items): `repair.qc` ticks and saves; with second user on someone else with `repair.qc_sign_off` signs off. Required → Ready is refused until done.
- **Work time** (`repair_time_logs`, `repair.time_log`): Start work / Stop my clock on the job; one running clock per person (starting on another job stops the first); total and per-person time; every start / stop is on the timeline.
- **Parts to order** (`repair_part_requests`, `repair.add_parts`): name, qty, supplier; "Job waits for it" moves an open job to Waiting for parts; Ordered / Arrived / Not needed; when the last open request arrives (or is dropped) a job in Waiting for parts goes back to In progress. Shop-wide list with a shopping list: **Repair › Parts to order** (`/repairs/parts`).
- **Pickup & drop** (`pickup` jsonb, `repair.pickup_drop` or `repair.update`): pickup / drop address and time, done ticks, rider (a staff member), charge (shown only — add it as labour), note; addresses print on the job card.
- Services: `services/repair-extras.ts` (time log, parts, pickup) on top of `lockJob / assertJobOpen / logJobEvent` from `services/repair.ts`; job-page cards `components/repairs/QcCard.tsx`, `JobExtrasCards.tsx`. Tests: `tests/devices-feedback-video.test.ts` (settings helpers).

## Tests (`tests/repair.test.ts`)

- Create a batch of two devices: two jobs, one batch_no, two draft bills.
- Add a part: stock goes down by 1 and the FIFO layer is used. Remove the part: stock is back.
- Serialised part: the serial becomes `sold` with the job bill line. Removing it puts the serial back to `in_stock`.
- An advance taken before any line exists ends up in the wallet. On Deliver it is applied and the bill is paid.
- Deliver: the sale is finalised with its INV number, the job is read-only, `warranty_until` is set, and the commission entry is created for the technician.
- Cancel with an inspection charge: parts are reversed and a small sale is made. Without it, nothing is billed and the advance stays in the wallet.
- Invalid transition (`delivered` → `in_progress`) is refused.
- Tenant isolation: a job id or product id from another business is refused.
- `view_assigned_only`: lists and the job page hide other technicians' jobs.
- The tracking page by token shows no lock and no notes. An unknown token returns 404.

## Any item, and Quikpair parity round 5 (2026-12-10)
- A job is for **any item**, not only phones: item types (Settings › Repair) choose which boxes the form asks (registration no., kilometres, fuel level …), kept in `repair_jobs.item_details` (migration 0097; `services/repair-items.ts`, `ItemFields.tsx`, tests `repair-items.test.ts`).
- Several items in one go: each can have its own promised date and technician. The batch box has **Take money** for all its jobs.
- Status window: **Save & WhatsApp** and **Save & print card**. List filter **Paid or not** (`?pay=unpaid|part|paid`).
- Tracking page: the customer's other items of the same batch, and "Tell us how we did" once delivered.

## Quikpair parity round 6 (2026-12-28)
- **List, desktop:** View, Edit, Status, Pay and WhatsApp are icons on the row, the rest under "···". Also shown: the customer's business name, a call link on the mobile, the bill discount, ✓ Resolved, and the customer's stars (`feedback.view_all_staff`; with `feedback.view` only on one's own jobs).
- **List, phone:** the card has the same marks plus Paid / Part paid / Refunded; buttons are View · Pay · Status · WhatsApp · More (Edit is under More when all five apply).
- **Job page:** "Bought from …" under a stocked part, from the purchase behind its stock batch. Staff with `repair.view_part_cost` only, never on the tracking page, and only once the stock has left (at Deliver).
- **Job page, batch and call:** a row of buttons at the top opens the other items of the same batch; the customer's numbers are call links.
- **Job card papers:** `?format=` a4 (with the customer slip) · compact (one A4 page) · a5 (one A5 page) · 80. Settings › Repair › Job card picks the usual one (`cardFormat`). The one-page sizes shrink to fit, not below 60 %.

## Print layouts (2026-12-29)
The shop arranges its own **job card** and **item sticker** in Settings › Repair print layouts (`/settings/repair/layouts`, `repair.settings`). Nothing changes for a shop that makes none: the standard card and sticker stay.

- **Editor** (`components/repairs/layouts/LayoutEditor.tsx`): any paper size (15–210 × 8–297 mm); add a field, own words, barcode, QR, tracking QR, customer signature, line or box; drag, resize by the corner, arrow keys (0.5 mm, Shift 5 mm), type exact mm, undo, zoom. Text that does not fit gets smaller, is cut with "…", or goes to the next line and then gets smaller (down to 60%) until it all fits. Warnings: past the edge, barcode too narrow to scan, two things on top of each other, and text too long for its space (also shown above the real card or sticker, on screen only). Fields cover the whole New job form, with the customer's own warranty and its end date, "screen lock given" (never the lock itself) and the pickup / drop addresses (2027-01-01).
- **Printed form:** add a picture of the pre-printed paper as a guide and place the fields on its blanks. The picture **never prints**. "Move the whole print" shifts everything by mm when the printer feeds a little off; **Test print** prints one page with an mm ruler.
- **Choice:** one layout per kind for all branches, or per branch; deleting a layout returns its branches to the standard one. "Copy" starts a new layout from an old one. The last 20 saves are kept (Old versions › Put back). Two people saving the same layout: the second is told to reload.
- **Printing:** card = one page per item of the batch (`?layout=`; the standard formats stay as buttons). Sticker goes through the label tools (`?t=L<id>`, `?qty=`), so it goes straight to a TSPL / ZPL printer or prints from the browser. Amounts have no currency sign.
- **New job › Print after creating:** ticks for job card and sticker, and stickers per item; remembered on the device. With both on, one window prints the card, then opens the stickers (on a touch device: a "Next: print sticker" button).
- **Problem on every sticker (2027-01-01):** the picked problems and the typed description both print — own layouts, label templates (description on its own line) and the built-in sticker (over the lines that are free, also on 50 × 25). The built-in sticker prints exactly one label per item, with no blank ones.
- **Code:** `lib/repair-layout.ts` (fields, sizes, placing, starters; pure), `services/repair-layouts.ts`, tables `repair_layouts`, `repair_layout_versions`, `repair_layout_choices` (migration 0112), test `tests/repair-layout.test.ts`.
- **Not checked yet:** a real label printer, the desktop app's silent print of a custom paper size.

## Loyalty points (2026-12-28)
With the Loyalty module on, a repair bill earns points at delivery, at the sales rate or at the repair rate set in
Settings › Loyalty points › Points on repairs. The job shows the customer's points and what the delivery gives; the
delivery receipt prints what was earned. Rules: modules/loyalty.md §5a. Tests: `tests/repair-loyalty.test.ts`.

**Paying with points (2027-01-01, loyalty.md §6a).** Deliver shows "Use points" when the customer has enough; the rest is
paid as usual or goes on credit. A delivered job that still owes has **Use points** beside Take payment. A refund gives
the same share back as points, and Edit bill gives points back first. Needs `loyalty.redeem`.

## Repair CRM (2026-12-28)
`/repairs/crm` (Repair menu, and a CRM button on the list): every delivered repair, to call the customer, send the feedback message and write down what they said. Mock-up: `docs/mockups/repair-crm.html`.
- **Who:** `feedback.follow_up` and any view of repair jobs; the Feedback module must be on. Jobs are the ones the user may see (`repairScopeSql`: own branches, a technician only their own). Send message also needs `feedback.ask`.
- **What is listed:** delivered jobs of the last 30 days, or the dates picked. Refurbish jobs and the walk-in customer are left out. An open call back stays listed whatever its age while no dates are picked.
- **Tabs:** To contact (nobody messaged or got an answer yet) · Message sent · Call back · Feedback received · All delivered. Filters: search, technician, delivered dates.
- **Write down the call:** *Answered* with stars and words goes on the job's feedback; at or below the low-rating setting it opens a call back. "Customer gave no rating" closes it. *No answer* is only logged, the customer stays where they were. *Call later* needs a day and moves them to Call back. Once there are stars (from the link or a call) staff can't change them, only log calls and settle the call back; the customer can still change them by the link for the days set in Settings › Feedback.
- **Send message** marks the customer as asked, logs it and opens WhatsApp with the link. Not for customers without a mobile, who opted out, or who already answered.
- **Ask for Google review** (panel, needs `feedback.ask`): WhatsApp with the company's review link from Settings › Feedback. Any delivered customer with a mobile who takes messages, rated or not; noted in the history, the tab does not change. Reviews stay on Google and are not read back. Without a link the button is hidden.
- The words of both messages are in Settings › Message templates.
- No tables of its own: `feedback` + `feedback_follow_ups`, so Feedback shows the same ratings and call backs.
- Code: `services/repair-crm.ts`, `app/(app)/repairs/crm`, `components/repairs/RepairCrm.tsx`. Tests: `tests/repair-crm.test.ts`.

## Repair prices (2026-12-28)
**Repairs › Repair prices** (`/repairs/prices`): the brands and models a shop repairs, the issues it fixes, and what each issue costs per model and price group. Mock-ups: `docs/mockups/repair-price-list.html`, `docs/mockups/repair-issue-charges.html` (issues and default charges, 2026-12-29).
- **Which price is used** (`resolvePrice` in `lib/repair-price-shape.ts`, the same on the screen and the server): 1. the model's own price for the customer's group, 2. the model's own Normal price, 3. the issue's default charge for the group, 4. the default Normal charge. So a B2B customer pays the model's Normal price when it has no B2B price, even if the issue has a B2B default. 0 is a price.
- **Issues & default charges** (`?view=issues`): one issue is one charge (Labour, Display change, Battery change…): its name, the items it is used for (or all), a default charge per price group, and "On every job" (ticked on each new job). Adding, changing and removing issues needs `repair.prices.charges`, the amounts `repair.prices.change`. An issue saves at once; amounts typed in the table are saved with Save changes.
- **Grid:** item buttons on top, brands beside it, search, "No price of its own". The first row is the default charge; under it one row per model with the issues of that item as columns. "Prices for" switches between Normal and each active price group. A grey number is what is used while the box is empty.
- **Model panel:** click a model for all its issues × price groups in one table, its name, "+ Add issue" and Remove. "+ Add model" opens the same panel with item, brand and model. On phones the list is cards and the panel fills the screen.
- **Saving:** new, renamed, removed and priced models are kept while filtering and saved together (Save changes, Ctrl+S). "Fill all listed" sets one charge on every model listed. Removed brands, models and charges stay on old jobs.
- **Excel:** download the listed models (.xlsx or CSV), change or add rows, upload, look over the check, Apply. `Ref` finds the row and lets its name be corrected; an empty Ref is found by category + brand + model, else it is a new model. An empty price or a missing row changes nothing; `default` clears a price. Rows with a problem are skipped. The .xlsx has a second sheet, **Issues** (name, used for, on every job, default per group), to add and change issues; a new one can be a column of the Models sheet in the same file. A sheet is known by its columns, so an Issues sheet can also come alone as CSV. Issues are not removed from Excel.
- **AI connector** (docs/26): `repair_prices.list`, `repair_prices.set`, `repair_prices.set_issue`, all by name; every wrong name is told at once and then nothing is saved.
- **Add devices from online:** pick the item (phone, tablet, laptop, desktop, smart watch), tick brands, Add. Names only, no prices. The names come with the app: phones in `src/data/repair-phones.json`, the rest in `src/data/repair-devices.json` (made by `scripts/device-list/build.ts`). For phones, tablets and watches the server also reads Google Play's device list at that moment and adds names Google did not have when our lists were made (`playSeen` holds marks of the names looked at; kept 12 hours in memory). No internet = the app's own names. Laptops and desktops grow only with a new version of the app.
  - Sources: Google Play's supported devices, Apple's "identify your model" pages, Wikipedia and Wikidata for some older phones, linuxhw/DMI (linux-hardware.org, CC BY 4.0, credited in the window) for laptops and desktops.
  - No doubles: a brand is one per company and a model one per brand and item, whatever the capitals. Every line has a key (`seed_key`; other items than phones start with the item): adding the list again adds only new lines and leaves alone what the shop renamed or removed.
- **Names typed on a job** (`learnModels`): with "Type freely" a new brand or model joins the list when the job is saved, for those with `repair.models.add`; for others earlier jobs keep suggesting it. "Pick from the list only" can be switched on once the list has a model.
- **On a job:** the price group is the customer's own, else their customer group's, else the branch's, else Normal (`customerPriceGroup`). New job and "+ Add item" show each issue's price in the "What's wrong" list; picking one ticks its charge, and every-job charges are ticked from the start. Under each amount is where it comes from; "Show other charges" lists the rest. A model that isn't on the list gets the default charges. "+ Labour" offers them too. Ticked ones become labour lines on the job's bill and, when no estimate was typed, the estimate. The server works the amount out; a typed amount counts only with `repair.edit_price`. Warranty jobs keep the warranty rule. Parts use the product's price of the same group. Later price changes don't touch saved jobs.
- **Tables** (migrations 0110, 0111): `repair_brands`, `repair_models`, `repair_charge_types` (the issues; `used_for` null = all items), `repair_model_charges`, `repair_charge_defaults`. The brands and models of Products › Brands were copied once; product brands are separate from then on. `brand_models` stays in the database for older apps and is not used any more.
- **Sync** (docs/18): the same name or list line made on two nodes is one row; of two prices for one cell the latest wins; a ready-made row nobody edited never replaces an edited one (`READY_MADE`). A PC updated from an older version downloads the list once (`REFRESH` 4; 5 for issues and default charges). The same issue made on two nodes: the settings changed last.
- Code: `services/repair-prices.ts`, `lib/repair-price-shape.ts`, `app/(app)/repairs/prices`, `components/repairs/RepairPrice*.tsx`, `RepairIssues.tsx`, `JobCharges.tsx`. Tests: `tests/repair-prices.test.ts`, `tests/sync-repair-prices.test.ts`, `tests/sync-client.test.ts`.

## Transfer to another branch (2026-12-31)
Mock-up for this and the next two parts: `docs/mockups/repair-transfer-and-targets.html`. Service `repair-transfer.ts`, screen parts `RepairTransfer.tsx`.
- **Where:** tick jobs on the list › *Transfer to another branch* (*Select all* = the jobs on this page); "···" of a row; *Transfer* on the job page. Shown with `repair.transfer` when the business has more than one active branch. With several branches the list also shows each job's branch.
- **To:** any active branch of the business. Someone who works only at the first branch no longer sees the job afterwards.
- **What moves:** `repair_jobs.location_id` and the draft bill's branch. The job keeps its number, customer, photos, timeline and advance (the money stays with the branch that took it). Parts come from the new branch's stock, because stock only leaves at Deliver.
- The technician is cleared when they don't work at the new branch. A running work clock stops.
- **Stays, with the reason shown:** closed jobs, refurbish jobs, jobs with a final bill, and jobs with a serial-numbered part picked (it is from the old branch's stock; remove the part first). The others in the same selection still move.
- The timeline says from, to, the note and who; both branches' lists update live.

## Another company's job number, and the comment (2026-12-31)
- **`ref_no`** (migration 0116): the number the same repair has at another company, for example a Samsung service centre's job card. The shop names the box in Settings › Repair (`refLabel`, default "Company job card ref."; off = hidden everywhere). On the new, add-item and edit forms, the job page, the printed card, own print layouts, list search, the Repairs by IMEI report and the Excel import.
- **Comment (staff only)** is the old staff note (`notes`), now under the problem description. Job page and report; the customer never sees either on the tracking page.

## Repair time targets (2026-12-31)
- Settings › Branch targets › *Repair time targets*: "Completed within 3 days, for 70 % of repairs" and "within 5 days, for 95 %". Both numbers can be changed. The same for every branch, so it needs `location.targets` and all branches. Kept in `settings.repair.timeTargets`; saving Settings › Repair leaves it alone.
- **Counted** in calendar days on the shop's clock, from received to ready (delivered, if never marked ready), by the day the item became ready. Cancelled and returned items don't count. A moved item counts for the branch that has it now.

## Phone alerts (2027-01-01)
A message on a person's own phone, tablet or PC, also with the app closed. Uses the order messages' plumbing (docs/41 §7, docs/23).
- **Switch:** Settings › *Repair alerts on this device* › **My repair jobs**. Off until each person switches it on; needs any "view repair jobs" permission. Signing out ends it. Website and Android app connected to the website only, not a shop PC. iPhones aren't supported for staff.
- **Given to you:** the technician, when a job is made for them, or its technician is changed to them (assign, or the edit screen). Given away and back is news again.
- **Ready:** whoever took the job in, and its technician. "Not fixed" is added when it was marked so.
- Never the person who did it. Only jobs they may open (view all / assigned only / own), at their own branches, while they are active and the module is on.
- **Words** (`lib/repair-push.ts`): job number, item, problem, warranty, urgent or express. No customer's name and no prices, as it shows on a locked screen. Several jobs at once make one message. Tapping opens the job, or the list for several.
- **How** (`services/push.ts` `tellRepairs`): looks at the last 12 hours of `repair_status_events` and tells what `repair_pushes` doesn't have yet. Called after every job change, when a shop PC's changes arrive, and by the 5-minute job, which also retries a failed send. A change is found by its event: the job's first one, a "Technician: …" line, or the move to Ready. Don't reword that line.
- A job marked ready with an earlier time (`repair.backdate`) is told only when that time is within the last 12 hours and after the switch was turned on. The same goes for an earlier received time.
- **Tables** (migration 0123, never synced): `repair_pushes`; `push_subscriptions.orders` / `.repairs` say what a device hears, so orders and repairs switch on and off apart.
- **Android app:** a newer version shows repair jobs in their own "Repair jobs" channel with the phone's usual sound, also while the app is open. Older versions use the new-order ring, and show nothing while the app is open.
- Tests: `tests/repair-push.test.ts`.
