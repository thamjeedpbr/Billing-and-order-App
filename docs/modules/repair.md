# Module — Repair (service jobs for phones, laptops, electronics)

Optional module **`repair`**: switch it on in `businesses.enabled_modules.repair`. A plan must allow it (doc 19, plan templates in doc 25 §3).

**Source.** Quikpair `Repair*` models, `RepairController`, `RepairObserver`, `TrackRepairController`, `Reports/RepairReportController`, and the frontend pages `src/pages/repairs/*`. That design is improved here and tied into our documents, stock and wallet. Doc 25 §7 lists the Quikpair bugs we avoid.

**Build status (2026-11-12, v2).** Built: everything in Features 1–9 and 11 except the items below. Edit job (`/repairs/[id]/edit`, customer change only before an advance), delete a fresh job, before/after photos (shared `attachments`, also picked on New job and uploaded after save), warranty re-entry modal (labour / parts pricing from settings), estimate approval by staff **and by the customer on the tracking link** (only for the amount the page showed), technician board `/repairs/board` (drag or arrows, technician filter; live through `services/repair-live.ts` — Realtime broadcast per location, SSE on desktop, 30 s poll without a live channel; the list re-renders on the same ping), device sticker `/repairs/[id]/sticker` (QR of the job no, 38×25 … 58×40 mm), editable status names, WhatsApp message templates per event (offered after Ready / Deliver / Close, logged on the timeline), reports at `/repairs/reports` (the 7 below, CSV + print), dashboard card `components/dashboard/widgets/RepairWidget.tsx`, best-effort rate limit on `/t/[token]` (`lib/rate-limit.ts`). WhatsApp Cloud API auto-messages (Settings › Messaging, `services/whatsapp.ts`: received / approval / ready / delivered; the click-to-chat prompt is skipped for an event that is sent automatically). **Not built:** technician commission (§10 — the commissions module has no service yet), row actions on the list, adding a device to an existing batch, photos on status events, POS "New job" shortcut.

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
- **Closed (read-only):** `delivered`, `cancelled`, `returned_unrepaired`. Corrections after delivery go through a normal sales return on the job bill.
- Every change writes `repair_status_events` (from, to, user, note, photos, at).
- `ready` sets `ready_at`. `delivered` sets `delivered_at` and `delivered_by`.
- **Statuses the business can rename:** the labels are editable in Settings › Repair. The keys stay fixed, because reports and messages depend on them.

## Features

1. **New job** (EditorLayout, F2 on the repairs list; also "New job" on the POS more-menu):
   - **Customer:** F4 picks one, or adds a customer quickly with name and mobile.
   - **Device:**
     - Scan or type the IMEI or serial. If we sold that serial, it fills in the product, sale date and **warranty until** (from `product_serials.warranty_until`), with a "Warranty" badge.
     - Otherwise staff choose a brand and model, or type them freely.
     - Colour, and an optional product from the catalogue.
   - **Several devices:** "+ Another device" adds a row. All the devices then share one batch.
   - **What's wrong:** problem chips. Seeded per shop type (Display, Battery, Charging port, Water damage, Software, Camera, Speaker/Mic, Back glass, Other) and editable in settings. A description box beside them.
   - **Handed in with:** accessory chips (SIM tray, Cover, Charger, Memory card, Box). Also **risks** the customer accepts (data loss, display may not survive, already opened elsewhere).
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
   - **Print:** job card (A4 or 80 mm), device sticker (job no + barcode, label printer), delivery receipt (the sale receipt).
   - **Share:** WhatsApp click-to-chat with the tracking link (message templates per status).
3. **Deliver** (modal, Bill):
   - It shows the lines, discount, the advance applied from the wallet, the balance, and the payment methods (as on the POS pay modal).
   - **On confirm, in one transaction:** finalise the job bill (`sale`, now numbered `INV-`), apply the wallet advance, record the payment or leave the bill on credit (with `sale.credit_sale`), set the job to `delivered`, and set `warranty_until` from the repair warranty setting (default 30 days, editable per job).
   - The receipt prints. The "delivered" WhatsApp opens if the setting is on.
4. **Cancel / Return unrepaired:**
   - A reason is required. All parts are reversed.
   - An optional **inspection charge** (setting: default amount, can be changed) is billed as a small sale. Without it, no bill is made and the draft is cancelled.
   - Any advance left stays in the wallet. Staff can refund it from the modal (`payment.refund`).
5. **Re-entry under warranty:**
   - "Came back" on a delivered job (or an IMEI scan on New job finds a recent job) creates a new job linked to the old one, with "Warranty" ticked when the old job's `warranty_until` has not passed.
   - Labour on a warranty job defaults to 0, and parts default to cost or 0 (setting).
6. **Repairs list** (PageHeader + Toolbar + InfiniteTable):
   - **Tabs with counts:** In shop (all open statuses) · Waiting for parts · Ready · Overdue (promised date passed and not ready) · Delivered · Cancelled.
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
| `dashboard.widget.repair` | Dashboard widget |

**Default roles:**
- **Technician** (new): view_assigned_only, change_status, add_parts, remove_parts, view_lock, board, print, report.own.
- **Cashier:** create, view_own, deliver, print, share.
- **Manager:** everything except delete and view_assigned_only.

## Reports (`lib/reports/defs/repair-*.ts`, group "Repair")

| Report | Rows / figures |
|---|---|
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
