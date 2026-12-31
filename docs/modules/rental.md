# Module — Rental (rent out phones, cameras, laptops, speakers, furniture …)

Optional module **`rental`** (`businesses.enabled_modules.rental`; the plan must allow it).

Source: Quikpair `Rent*` models, `app/Services/Rent/*` (Pricing, Totals, Lifecycle, Availability, Extension, Swap, Payment, AddOn, Report), `RentOrderController`, `src/pages/rent/*`.

The tier pricing, cheapest-cover solver, add-ons, insurance, extensions, swaps and calendar are kept. Quikpair has 28 rough edges; doc 25 §7 lists the ones designed out. The big ones:
- the client sets the price;
- rented units can still be sold at the POS;
- overdue units look free;
- no double-booking guard in the database;
- a kept deposit is never income;
- rental is missing from P&L and GST.

## Concepts
| Term | Meaning |
|---|---|
| **Rentable product** | A product with `is_rentable = true`. Two kinds:<br>• **Unit-tracked**: serialised, e.g. a camera with a serial. Every booking names the unit.<br>• **Bulk**: not serialised, e.g. 50 chairs. Bookings take a quantity. |
| **Rental fleet** | A location flagged `is_rental_fleet`, one per shop that rents. Units kept for rent are moved there with a stock transfer. Sales and the POS never pick stock from a fleet location. That keeps rented items away from the POS (Quikpair let the POS sell them). |
| **Rates** | Per product and tier: `hour`, `half_day` (12 h), `day` (24 h), `week`, `fortnight` (15 d), `month` (30 d), `custom` (N hours). An optional **insurance** price applies per tier. |
| **Add-on** | An extra that goes with the item (lens, tripod, charger, delivery helper). It is free, a flat price per rental, or priced per tier. It is either tied to one product or available on any rental. |
| **Rental** | The order: customer, dates, items, add-ons, deposit, delivery. Number from `nextNumber('rental')` (`RENT-{fyy}-{seq}`). |
| **Booking** | One unit (unit-tracked) or one quantity of a bulk item, for a time range. This is what the calendar and the availability check read. |
| **Rental bill** | A **draft `sale` document** (`sub_type = 'rental'`) created on Confirm. Rent, insurance, add-ons, delivery, late fees and damage charges are its lines. It is finalised (Bill) on return. |
| **Deposit** | Money held as the customer's own (a liability). It is a receipt marked **`payments.purpose = 'deposit'`** linked to the rental, and it is **left out of the wallet balance**, so "Apply from wallet" can't spend it by accident. On return it is refunded or partly kept. **The kept part becomes a line on the bill**, so it is income and taxed correctly. |

## Statuses
```
draft ─► confirmed ─► out ─► returned ─► closed
  │          │         │
  └──────────┴─────────┴──► cancelled
```
- **draft**: a quote. No bookings, no stock effect. It can be shared as a quote link.
- **confirmed**: bookings are `held` and the units are reserved on the calendar. The draft rental bill is created.
- **out**: handed over. Bookings are `out` and serials are `rented`.
- **returned**: every booking is returned. The bill is finalised on the way to closed.
- **closed**: bill finalised, deposit settled, nothing due (or due left on credit with `sale.credit_sale`).
- A rental with some units back and some still out stays `out`. The list shows "2 of 3 back".

## Pricing (`services/rental-pricing.ts`, server only)
1. **Duration:** `hours = ceil((end − start) / 1h)`.
2. **Cheapest cover:**
   - Search for the cheapest mix of the product's active tiers that covers at least `hours` (unbounded-knapsack dynamic programming over hours, money in `decimal.js`). Tie-break: fewer units, then larger tiers.
   - Example: rates day ₹500, week ₹2,500 → 9 days = 1 week + 2 days = ₹3,500.
   - **Grace minutes** (setting, default 30): a return within the grace window does not add a tier.
3. **Business-hours preset** (setting): e.g. 8 am–8 pm counts as one `half_day` when that tier exists (Quikpair's `force_tier`).
4. **Line:**
   - `rent = breakdown total × qty`
   - `insurance = Σ insurance price of the same tiers × qty` (only if ticked)
   - add-ons: `flat × qty`, or tier price of the **longest tier in the breakdown** × qty, recalculated whenever the dates change (Quikpair froze them)
   - Tax: the product's `rent_tax_category_id` if set, else its normal tax category (tax rules apply as for any line) (SAC for rental services: setting).
5. **Order:** order discount (% or fixed) on the pre-tax subtotal, then tax, then delivery and pickup charges.
6. **The client never sends money.**
   - The screen calls `quoteRental(lines)` to display figures.
   - Save recalculates from the products, dates and add-ons.
   - A manual price change is a separate field `price_override`, needs `rental.edit_price`, and is logged.
   - The stored `pricing_breakdown` jsonb is the server's output, kept for the printout.
7. **Deposit:** the default per product (`rental_deposit`) × qty. It can be changed on the rental.

## Availability
- **Unit-tracked:**
  - A unit is free for `[start, end)` when it has no `held` or `out` booking overlapping that range.
  - **An `out` booking past its end still blocks the unit until it is returned.** The overlap uses `upper = greatest(end_at, now())` while it is out.
  - A unit with a maintenance hold or status `damaged` / `lost` is never free.
  - Enforced by a **Postgres exclusion constraint**, so two bookings can never overlap even under a race:
    ```sql
    exclude using gist (serial_id with =, period with &&) where (status in ('held','out') and serial_id is not null)
    ```
    `period` is a `tstzrange`. The service extends `period` while a booking is overdue (the nightly job and the return step both do this).
- **Bulk:**
  - `free = qty at fleet location − Σ qty of held/out bookings overlapping the range` (overdue counted as above).
  - Checked inside the transaction after `select … for update` on the product's fleet `stock_levels` row.
- **Availability screen:** pick a time range → each rentable product with free / total, and for unit-tracked items the free serial numbers (real serial numbers, not database ids as in Quikpair) → **Book**.

## Features
1. **New rental** (EditorLayout, F2):
   - **Customer** (F4). On Confirm a check makes sure the customer has an **ID proof** attachment (setting: required for rentals, default on). It offers to add one there and then.
   - **Dates:**
     - Presets: Today 8–8, 1 day, 3 days, 1 week, 1 month.
     - Start and end time (date-time pickers in the business timezone).
     - A line may have its own dates (default = the order's dates).
   - **Items:**
     - Search rentable products. Each row shows free / total for the dates (live), qty, a breakdown chip ("1 week + 2 days"), rent, an insurance tick, a deposit, and add-ons (chips with qty).
     - Unit-tracked items can be pinned to a specific serial now, or chosen on Confirm.
   - **Delivery:** a tick, address, delivery time and charge; return pickup with its time and charge.
   - **Totals panel:** rent, insurance, add-ons, delivery, discount, tax, total; deposit (separate); **Take advance** (amount and method → wallet).
   - Buttons: **Confirm** (Ctrl+S) · Save as quote · Share quote (WhatsApp link) · Cancel.
2. **Rental page** (RecordHeader):
   - Header: rent no, status, customer, start → end (red when overdue), items out / back, and money due.
   - **Next actions:**
     - Confirm (picks serials for unit-tracked lines that have none).
     - **Hand over**:
       - per booking: tick it, add photos and a handover note, and choose the add-ons given;
       - collect the deposit, any advance, and a signature on the tablet (optional);
       - prints the **rental agreement** (terms, insurance terms, deposit, items with serials, return time).
     - **Extend**:
       - set a new end (per booking or all) and see the extra charge from the solver;
       - the availability check runs, and it refuses if the unit is booked next (with "Swap unit" offered);
       - Apply → the bill lines are updated and a `rental_extensions` row is written.
     - **Swap unit**: replace a faulty unit with a free one. The old booking becomes `swapped`, the old serial goes to `damaged` or `in_stock`, and a new booking runs from now to the end. The price stays the same.
     - **Take back** (return):
       - per booking: time back, condition (good / damaged / lost), photos, and an add-ons checklist (returned / missing / damaged with qty).
       - **Late fee: added automatically** from the solver for the extra time beyond grace. Waiving it needs `rental.waive_late_fee` and a reason.
       - **Early return:** setting either "charge the full booked period" (default) or "re-quote to the actual time".
       - **Damage / missing:** a charge line (amount typed, with the item's replacement value as a hint). For a lost unit, the replacement charge is a line and the unit is written off (stock adjustment reason "Rental loss" at the fleet location).
     - **Bill & settle**: shows the final bill (rent, extras, late, damage, discount, tax) and what is already paid (advance) and held (deposit). One modal:
       - apply the advance;
       - **use deposit for the balance** (moves deposit → bill payment, which is how a kept deposit becomes income);
       - collect any rest, or refund the rest of the deposit (cash, account or wallet).
       On confirm the bill is finalised (INV number). If nothing is due and the deposit is settled, the rental goes to `closed`.
     - **Edit bill** (built 2026-12-31): correct a rental that is back and billed (`services/rental-bill-edit.ts`), from the rental or from its bill.
       - Changes each item's rent, late fee and damage / loss, damaged or missing add-on charges, and the discount. A reason is required. The rental's own figures change, and the bill is built again from them; it keeps its number and date.
       - It is the normal edit of a billed invoice (`editFinalSaleTx`), so the same limits hold: `sale.update`, the person's edit limit, no return on the bill, not a signed e-invoice / IRN / e-way bill, not a closed month. Each figure also needs its own right: `rental.edit_price` (rent), `.waive_late_fee`, `.charge_damage`, `.discount` or `.edit_price`.
       - **Lower than what was paid:** deposit money comes off the bill first and is held again; any other money becomes the customer's advance. Or give it all back now (`rental.deposit_refund` for the deposit part, `payment.refund` for the rest).
       - **Higher:** the customer's advance and the deposit still held (`rental.deposit_apply`) can pay it, then collect the rest or leave it due (`sale.credit_sale`).
       - A closed rental with a deposit held again goes back to "Back — to settle" until it is refunded. One whose deposit is all used closes.
       - Interim bills are not edited: rent can't go below what they already charged. A cancelled rental's bill is not edited here either.
       - Timeline and audit log: old and new total, each change, the money and the reason. When the bill is locked, the rental page says why.
     - **Cancel** (confirmed or out):
       - pricing choice: none (cancel fee 0), a cancellation fee, or re-quote up to now (if it was out);
       - units still with the customer must be taken back first (Quikpair put them back in stock without a return);
       - money left goes back to the wallet or is refunded.
   - **Timeline:** status changes, handover, extensions, swaps, returns, payments, messages.
   - **Print:** quote, rental agreement, handover slip, return slip, bill (sale receipt).
3. **Rentals list** (PageHeader + Toolbar + InfiniteTable):
   - Tabs with counts: **Today** (going out today and due back today) · Out · **Overdue** (per booking: any unit past its end) · Upcoming · Quotes · Closed · Cancelled.
   - Filters: product, customer, dates, delivery needed, location.
   - Search: rent no, customer, mobile, serial.
4. **Calendar** (`/rentals/calendar`):
   - Rows = units (unit-tracked) or products (bulk, showing qty used / total). Bars = bookings, coloured by status; overdue bars are red and stretch to now.
   - Day / week / month zoom.
   - Dragging a bar's end extends it (same checks and price preview as Extend). Clicking an empty slot starts a new rental for that unit and time.
5. **Maintenance holds:** put a unit on hold for a time range (or open-ended) with a reason. It is not bookable during the hold. Ending the hold makes it bookable again. The serial status changes only while the hold is current; the nightly job flips future holds when they start.
6. **Rates & add-ons:**
   - On the product page, a "Rental" tab: rentable tick, unit-tracked or bulk, rates per tier, insurance per tier, insurance terms, default deposit, rent tax category, product add-ons.
   - Settings › Rental › Add-ons holds general add-ons.
7. **Messages** (templates and click-to-chat; Cloud API later). The wording is edited in Settings › Message templates (modules/settings.md):
   - `rental.confirmed` (with the quote/bill link), `rental.reminder_pickup` (day before), `rental.reminder_return` (on the due day, morning), `rental.overdue`, `rental.closed` (bill and deposit refund).
   - The reminders run from the jobs queue (`enqueue('rental.reminders')`, daily, VPS timer).
8. **Settings › Rental** (`rental.settings`):
   - fleet location per shop; grace minutes; business-hours preset; early-return rule;
   - ID proof required; default deposit rule;
   - agreement terms; insurance terms default;
   - reminder switches;
   - SAC code / tax for rental lines;
   - cancellation fee default.

## Money & stock rules
- **The rental bill is the only revenue.** It is a draft `sale` (`sub_type='rental'`) from Confirm, and finalised at Bill & settle. Draft rental bills **move no stock**: the units stay owned and in the fleet location.
- **Advance:** an unallocated receipt (the wallet is simply the contact's unallocated payments, `customer-balance.ts walletBalance`), tagged `payments.ref_type = 'rental'`, `ref_id`, and set against the bill at settle.
- **Deposit:**
  - A receipt with `payments.purpose = 'deposit'`, `ref_type = 'rental'`, `ref_id`. `walletBalance` **excludes** `purpose = 'deposit'`, so a deposit never counts as spendable wallet money.
  - The contact header shows "Deposits held" (unallocated, un-refunded deposit payments) next to the wallet balance.
  - At settle the deposit is either:
    - **refunded**: a refund payment (`is_refund`, `refund_of_payment_id` = the deposit); or
    - **applied**: the deposit payment is **allocated to the rental bill** (`payment_allocations`), exactly how "apply from wallet" sets an advance against a bill. The bill's lines (late fee, damage) are the income.
  - The *Deposits held* report must always equal the sum of unallocated, un-refunded `purpose = 'deposit'` payments.
- **Lost unit:** a stock adjustment (reason "Rental loss") writes the unit off at cost, and the replacement charge on the bill is income. Both show in P&L, so the net is visible.
- **Fleet stock** is valued as stock at cost (a simple first version). Depreciation of rental assets is out of scope; mention it to the accountant.
- **Long rentals (monthly):** a setting turns on **interim bills**. At each tier boundary (e.g. every 30 days) the job queue creates a finalised bill for the period so far, and the next period continues on a new draft. This is v1.5; v1 bills once at return.

## Permissions (`rental.*`)
| Key | What it allows |
|---|---|
| `rental.view_all` · `rental.view_own` | List, calendar and rental pages |
| `rental.create` · `rental.update` | Quotes and rentals; edit a quote or confirmed rental (not after handover except extend / swap) |
| `rental.confirm` | Confirm (creates bookings) |
| `rental.handover` · `rental.take_back` | Hand over; take back |
| `rental.extend` · `rental.swap` | Extend; swap unit |
| `rental.edit_price` | Override the computed price |
| `rental.waive_late_fee` | Waive or reduce the late fee |
| `rental.charge_damage` | Add damage / missing / lost charges |
| `rental.deposit_collect` · `rental.deposit_refund` · `rental.deposit_apply` | Deposit money |
| `rental.bill` | Bill & settle |
| `rental.cancel` (dangerous) · `rental.delete` (dangerous) | Cancel; delete a quote |
| `rental.rates.manage` · `rental.addons.manage` · `rental.holds.manage` | Rates, add-ons, maintenance holds |
| `rental.calendar` | Calendar and availability |
| `rental.settings` | Settings › Rental |
| `rental.report.own` · `rental.report.all` | Reports |
| `dashboard.widget.rental` | Widget |

Default roles: Manager gets all except delete. Cashier gets view_own, create, confirm, handover, take_back, extend, deposit_collect, bill, calendar.

## Reports (group "Rental")
| Report | Rows / figures |
|---|---|
| Rental summary | Billed in period (by bill date, not created date): count, rent, insurance, add-ons, late fees, damage, discount, total; cancelled count |
| Utilisation | Per unit (serial) and per bulk product: booked hours ÷ available hours in the period (bulk: ÷ (hours × qty)); idle units |
| Overdue | Per booking: customer, phone, unit, due back, hours late, expected late fee |
| Deposits held | Per rental / customer: deposit held, since when, status |
| Revenue by product | Rent and extras by product and category |
| Damage & loss | Damage charges, units written off, net |
| Upcoming | Going out / due back in the next N days (for planning) |

## Dashboard widgets
- Going out today
- Due back today
- Overdue (count + list)
- Units out now / total
- Deposits held

## Data model
```sql
-- locations: is_rental_fleet boolean not null default false
-- products: is_rentable boolean not null default false, rental_tracking text ('unit'|'bulk'),
--           rental_deposit numeric(18,4), rent_tax_category_id bigint references tax_categories(id), rental_insurance_terms text

create extension if not exists btree_gist;

create table rental_rates (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  product_id bigint not null references products(id),
  tier text not null,                                -- hour | half_day | day | week | fortnight | month | custom
  hours int not null,                                -- 1, 12, 24, 168, 360, 720 or custom
  price numeric(18,4) not null,
  insurance_price numeric(18,4),
  is_active boolean not null default true,
  unique (business_id, product_id, tier, hours)
);

create table rental_addons (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  product_id bigint references products(id),         -- null = general add-on
  name text not null, description text,
  pricing text not null default 'flat',              -- free | flat | tier
  flat_price numeric(18,4),
  tier_prices jsonb,                                 -- {"day": 50, "week": 250}
  sort_order int not null default 0, is_active boolean not null default true
);

create table rental_orders (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  location_id bigint not null references locations(id),
  rent_no text not null,
  contact_id bigint not null references contacts(id),
  status text not null default 'draft',              -- draft | confirmed | out | returned | closed | cancelled
  start_at timestamptz not null, end_at timestamptz not null,
  delivery jsonb,                                    -- {required, address, at, charge, pickup_required, pickup_at, pickup_charge}
  deposit_required numeric(18,4) not null default 0,
  discount_type text, discount_value numeric(18,4) not null default 0,
  notes text,
  sale_document_id bigint references documents(id), -- draft from confirm, final at bill
  public_token text not null unique,
  confirmed_at timestamptz, handed_over_at timestamptz, returned_at timestamptz, closed_at timestamptz,
  cancelled_at timestamptz, cancel_reason text,
  created_by bigint not null references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz,
  constraint rental_dates_chk check (end_at > start_at),
  constraint rental_status_chk check (status in ('draft','confirmed','out','returned','closed','cancelled'))
);
create unique index rental_orders_no_uq on rental_orders (business_id, rent_no);

create table rental_lines (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  rental_id bigint not null references rental_orders(id) on delete cascade,
  product_id bigint not null references products(id),
  qty numeric(18,4) not null,
  start_at timestamptz not null, end_at timestamptz not null,
  pricing_breakdown jsonb not null,                  -- server output: [{tier, hours, units, unit_price, amount}]
  rent_amount numeric(18,4) not null,
  insurance boolean not null default false, insurance_amount numeric(18,4) not null default 0,
  insurance_terms text,                              -- snapshot at confirm
  price_override numeric(18,4), override_reason text,
  deposit_amount numeric(18,4) not null default 0,
  sale_line_id bigint references document_lines(id)  -- its line on the rental bill
);

create table rental_line_addons (
  id bigint generated always as identity primary key,
  rental_line_id bigint not null references rental_lines(id) on delete cascade,
  addon_id bigint references rental_addons(id),
  name text not null, pricing text not null, unit_price numeric(18,4) not null, qty numeric(18,4) not null,
  qty_returned numeric(18,4), return_condition text  -- good | damaged | missing
);

create table rental_bookings (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  rental_id bigint not null references rental_orders(id),
  rental_line_id bigint not null references rental_lines(id),
  product_id bigint not null references products(id),
  serial_id bigint references product_serials(id),   -- null for bulk
  qty numeric(18,4) not null default 1,
  start_at timestamptz not null, end_at timestamptz not null,
  period tstzrange not null,                         -- [start_at, greatest(end_at, now()) while out)
  status text not null default 'held',               -- held | out | returned | cancelled | swapped
  handed_over_at timestamptz, returned_at timestamptz,
  return_condition text,                             -- good | damaged | lost
  late_fee numeric(18,4) not null default 0, late_fee_waived_by bigint references users(id),
  swapped_to_booking_id bigint references rental_bookings(id),
  constraint rental_booking_no_overlap exclude using gist (serial_id with =, period with &&)
    where (status in ('held','out') and serial_id is not null)
);
create index rental_bookings_product_idx on rental_bookings using gist (product_id, period) where status in ('held','out');

create table rental_extensions (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  rental_id bigint not null references rental_orders(id),
  booking_id bigint references rental_bookings(id),  -- null = whole order
  old_end_at timestamptz not null, new_end_at timestamptz not null,
  reason text not null,                              -- planned | late_return | early_return
  amount_delta numeric(18,4) not null,
  created_by bigint not null references users(id), created_at timestamptz not null default now()
);

create table serial_holds (                          -- maintenance; also used by quotations (modules/products.md)
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  serial_id bigint not null references product_serials(id),
  kind text not null,                                -- maintenance | quotation | sales_order
  start_at timestamptz not null, end_at timestamptz,
  reason text, released_at timestamptz, released_by bigint references users(id)
);
```
- Documents: `sub_type = 'rental'` on `sale`. The number sequence `rental` is `RENT-{fyy}-{seq}`.
- Payments: `payments.purpose text not null default 'payment'` (`payment | deposit`), `payments.ref_type text`, `payments.ref_id bigint` (`repair_job` / `rental`). `walletBalance` and "Apply from wallet" skip `purpose = 'deposit'`.
- Serial status: `rented`, `damaged`, `lost`, `under_maintenance` are used.

## Services & actions
- `services/rental-pricing.ts`: `cheapestCover(rates, hours)`, `quoteLine`, `quoteRental`. They are pure functions and unit-tested.
- `services/rental-availability.ts`: `freeUnits(productId, range)`, `freeQty(productId, range)`, `assertAvailable(...)` (locks).
- `services/rental.ts`: `saveQuote`, `confirm`, `handOver`, `extend`, `swap`, `takeBack`, `settle`, `cancel`, `rotateToken`.
- `services/rental-holds.ts`.
- Job `rental.daily`: extend the `period` of overdue `out` bookings to now + 1 day, flip serial status for holds starting today, and queue reminders.
- Actions: `src/app/(app)/rentals/actions.ts`, plus `rentalsPage` in `list-actions.ts`.

## Tests (`tests/rental.test.ts`, `tests/rental-pricing.test.ts`)
- Cheapest cover: 9 days with day/week rates → 1 week + 2 days. Grace minutes do not add a tier. The business-hours preset works.
- The client cannot change the price. An override without permission is refused, and with permission it is logged.
- Confirm two rentals for the same serial over overlapping times → the second fails (exclusion constraint), including under a parallel race.
- Bulk: 10 chairs at the fleet, 7 booked → 4 more is refused, 3 is accepted.
- Overdue: a unit still out past its end blocks a new booking that starts after the old end.
- POS: a fleet-location unit is not sellable.
- Take back late → the late fee line is added. Waiving it without permission is refused.
- Deposit: collect 2,000 (wallet balance unchanged), damage 500 → allocate 500 of the deposit to the bill and refund 1,500. Deposits held goes back to 0 and the damage counts as income.
- Lost unit: written off by stock adjustment, and the replacement charge is billed.
- Cancel while out without taking the units back → refused.
- Swap: old serial damaged, new booking from now to the end, price unchanged.
- Tenant isolation on booking, product, add-on and customer ids (Quikpair could extend another company's booking).

## Build status (2026-11-12, v1.5)
- Built: quotes, confirm, hand over (ID-proof check when the setting is on — a `id_proof` attachment on the rental or the contact), extend (whole rental or per line), swap unit, add item to a running rental, add-ons (free / flat / per tier, re-priced with the dates, return checklist with a missing / damaged charge), take back (late fee, damage, lost unit written off, bulk damaged / lost qty written off through the stock engine as "Rental damage" / "Rental loss"), early return "full" or "re-quote", interim bills ("Bill so far"), bill & settle, cancel.
- The order discount is a fixed header discount on the rental bill (lines keep the real rates). An interim bill applies a percentage discount to itself; a fixed discount stays on the last bill.
- Maintenance holds are `serial_holds` (no exclusion constraint; checked under the serial row lock). `rentalDailyTx` (services/rental-extras.ts) flips holds that start / end — wire it to the `rental.daily` job.
- Public quote `/r/[token]` (token `<businessId>-<22 chars>`): items, period, money, terms; "Accept" only records the name and time (staff still Confirm).
- Screens: `/rentals/addons`, `/rentals/holds`, `/rentals/reminders` (WhatsApp click-to-chat), `/reports/rentals` (was `/rentals/reports`, redirects); widget `components/dashboard/widgets/RentalWidget.tsx`.
- WhatsApp Cloud API auto-messages (Settings › Messaging, `services/whatsapp.ts`, off by default): a new quote, due back within 24 h and overdue (past end + grace, at most 7 days back) — the last two from the hourly `rental_daily` job, once per end time (an extension that runs late is told again). Result on the rental timeline (`rental_events.event = whatsapp`).
- Built since: delivery / pickup times on the editor, add-ons on the New rental screen, on-screen signatures (hand over), Cloud API auto-messages (above).
- Not yet: rental lines in the main Reports index, depreciation.

## Quikpair parity (2026-11-13)
- Custom rate tiers: a product can have extra "N h block" rows with their own hours; the cheapest-cover solver uses them like the fixed tiers.
- Rental tax per product: `products.rent_tax_category_id` (else the product's own tax) and `rent_tax_inclusive` ("Rates include tax"). The quote, the rental page, the agreement, the public quote and the bill all show the tax row. Delivery charge has its own tax category and included switch (in `rental_orders.delivery`).
- Discount and insurance can be changed after hand over (any status except closed / cancelled, and only while the bill is a draft) — "Discount / insurance" on the rental page; a discount can also be set at take back and at settle. Key `rental.discount` or `rental.edit_price`; audit `discount_changed` / `insurance_changed`, timeline event `adjusted`. A % discount is taken on the gross (with tax) rent + insurance.
- Delivery and pickup times on the editor, rental page, agreement, calendar (D / P marks, "Deliveries & pickups" list) and reminders.
- `/rentals/availability`: total / booked / on hold / free per item for a period; a unit row opens `/rentals/availability/[unitId]` with its bookings and holds.
- Reports: "Utilisation by unit" (booked hours / hours in the period).
- Extend and late return offer "same tier repeated" (Quikpair) or "cheapest re-quote"; the screen picks the cheaper by default. A line priced "same tier" keeps its breakdown until it is edited again.
- Per-line "Charge as": cheapest (auto), only one tier (forced, follows the dates) or a typed breakdown (manual, kept on re-quote) — needs `rental.edit_price`, audited. `rental_lines.pricing_mode`.
- Insurance terms per product (`products.rental_insurance_terms`, copied to `rental_lines.insurance_terms`), printed on the agreement and the public quote.
- **Photos per unit**: each booking row on the rental page has its own photos (attachment entity `rental_booking`, kinds Before / After / Photo), so a dent stays with the unit that had it — a swap gives the new unit its own set. Loaded for all units in one query (`listAttachmentsMany`); add / remove needs `rental.update`, `rental.handover` or `rental.take_back`.

## Round 2 (2026-11-13)
- **Booking desk** `/rentals/availability`: search name / SKU / barcode / serial, presets Today / Tomorrow / Weekend / Next 7 days, each item's tier rates and the price of the window for one unit (`windowPricesTx`, services/rental-desk.ts). "Book" or a small cart opens New rental prefilled: `/rentals/new?start=&end=&loc=&items=12,15x2,18:55` (`lib/rental-prefill.ts`; productId, productId x qty, productId : serialId).
- **Calendar**: Month view (default) with bars coloured by item, "+N more", product filter and legend; a day opens a drawer (pickups, returns, booked all day, "New rental on this day"), a bar opens a drawer linking to the rental. The 14-day grid is the "Units" view; an empty cell starts a new rental for that unit and day.
- **Rentals list**: filters in the URL (`from`, `to` = booking window, `customer`, `loc`, `delivery`, `due=1`, `min`, `max`) with presets and removable chips; row buttons Open, Edit (quote), Take money, Print, WhatsApp, Cancel (each by permission; Take money / Cancel open the rental with `?do=money` / `?do=cancel`).
- **Payment ledger** on the rental page and the agreement: advance, deposit, bill payments, paid from wallet, advance / deposit set against the bill, refunds, deposit refunds, left in wallet — date, method, who, reference. "We owe the customer ₹x" (unused advance; deposit once the rental is over) and **Refund** at any status (`rental.refund`): to cash (refund payments, deposit first) or kept in the wallet (deposit out + back in as wallet money; advance marked `refund_wallet`). A returned rental with a final bill and nothing held closes.
- **Line breakdown**: "2 × day @ ₹500 + 1 × 6 h block @ ₹150", duration "3d 4h", the tax rate and whether it is included — on the rental page and the agreement.
- **Commission agent** on a rental (`rental_orders.commission_agent_id`, same modes as a sale's agent): picker on New / Edit and "Agent & terms" on the rental page; copied to every bill's `documents.commission_agent_id`; the commission engine's rental earner is the agent, else whoever made it. The rental page shows who earns and the state (earned / on the final bill / no rule).
- **Customer ID** on the contact (`contacts.id_type`, `id_number`, `id_verified_at`, `id_verified_by`): contact page and rental page ("Update ID"). Settings › Rental "Confirm only when the customer's ID is verified" (default off).
- **Rentals on the contact page** (`components/rentals/CustomerRentals.tsx`): open, overdue, deposits held, lifetime rent, latest rentals.
- **Cancel** offers: no charge, a fixed fee, time used (re-quoted to when the items came back) or the full charge — the last two only after hand over; they finalise the bill (advance first, then deposit; the rest shows as owed).
- **Swap warning**: marking the old unit damaged / maintenance lists its later bookings on other rentals (`swapImpactTx`).
- **Confirm picker**: lines with no unit show the units to be assigned; staff can change them.
- **Per-line dates**: a line can have its own start / end inside the rental ("Own dates…" on the editor); pricing and bookings use them.
- **Insurance terms per rental** (`rental_orders.insurance_terms`) override the item / shop terms on the agreement.
- **Agreement**: payment history, a PAID / BALANCE DUE stamp, Settings › Rental › layout classic / compact.
- **Reports**: rentals by status, cash-flow block, CSV export (`/rentals/reports/export`) and Print.
- **Dashboard widget**: Today / Tomorrow switch for pickups and returns.
- Small: Call link on the rental header, delete a quote with no bill or money (`rental.delete`), "Bill as half day" after the "Today 8–8" preset when an item has a half-day rate (no price permission needed, ≤ 12 h).
- Schema: `contacts.id_*`, `rental_orders.commission_agent_id`, `rental_orders.insurance_terms`, `commission_rules.used_only` — needs a migration. Run `pnpm db:seed` for `rental.refund`.

## Quikpair parity, round 3 (2026-12-10)
- **Take money**: the deposit (or rent) still owed is filled in; a reference box for anything but cash. **Hand over** shows the total to take now.
- **List**: "Delete quote" on a draft (`rental.delete`; refused once money or a bill exists).
- **Customer page** `/r/[token]`: paid, still to pay, deposit held; while the items are out, "Ask to keep it longer" opens WhatsApp to the shop.
- Not built: undo of one wrong payment (use Refund), automatic WhatsApp for confirmed / deposit refunded, quiet hours, suggesting the last agent.
