# 32 — Staff & Payroll (HRM module) — plan

**Status:** H0 + H1 + H2 + H3 built 2026-11-28; H4 built 2026-11-29: end of service and final settlement (§9), then My HR, bank / WPS files, HR reports and AI tools (§9a) (docs/17). The monthly end-of-service provision journal is left out. Reference: aipos `Modules/Essentials` (HRM + payroll), see §12.

An optional module, **Staff & payroll** (key `hrm`), for the people who work in the shop: their records, photo and papers,
what they are paid and how often, their benefits, the dates that must not be missed (iqama, insurance, visa, contract),
and paying them. Salary always lands in the books as an **expense** through the staff ledger that already exists
(modules/accounting.md §Staff ledgers), so P&L, cash book, expense reports and the staff statement stay right with no
second set of numbers.

Switched on in Settings › Modules like any other optional module. Off = the app looks exactly as it does today.

---

## 1. The one big decision: staff and users are the same people

Today every row in `users` is a sign-in (`auth_user_id not null`). A helper in the cutting room, a driver or a cleaner
never signs in, but they are paid, they have an iqama, and they can already be named on an expense ("for" a staff
member), on the staff ledger and on commissions — all of which point at `users.id` (49 foreign keys).

**Decision:** keep one table for people, make the sign-in optional.

- `users.auth_user_id` becomes **nullable**. A person added with **Can sign in = off** gets no Supabase Auth account,
  no password and no PIN, and needs no email, role or location (a username like `ravi.kumar` is made up for them).
  Nothing can sign in as them; plan seats count only people who can sign in.
- Settings › Users is renamed **Staff** (menu and page title; the route stays `/settings/users` with `/staff` as the
  new home when HR is on). The list gets a **Sign-in** column (Yes / No) and a filter.
- Turning **Can sign in** on later asks for username / email / password and the roles and locations — the form that
  exists today. Turning it off keeps the Auth account and the roles but blocks sign-in (the session check already
  refuses `allow_login = false`), so turning it back on needs no new password; the person, their history and HR data stay.
- The rule "a business always keeps one active Admin who can sign in" is unchanged (`otherActiveAdmins` already
  counts `allow_login`).

This part is **core, not HR**: even without the module a shop can add a no-login staff member so salary, advances and
"expense for" work for them. The HR module adds everything below on top of the same person.

Why not a separate `employees` table: every existing feature that names a person (expense for, staff ledger, Post
salaries, commissions, technician on a repair, lane rep, rider) would need a second picker and a mapping. One table
means a non-login helper is instantly available everywhere a person is picked.

---

## 2. What the module adds (plain list)

| # | Feature | What it does |
|---|---------|--------------|
| 1 | **Staff profile** | Employee code, photo, designation, department, permanent / temporary / contract / probation, joining date, end date, date of birth, nationality, emergency contact, address, bank / wallet details for salary, status (active · on leave · resigned · terminated · absconded) with leaving date and reason. |
| 2 | **Documents with expiry** | Passport, iqama / Emirates ID / residence permit, visa, work permit, health card, driving licence, contract, any custom type. Number, issue date, **expiry date**, "remind me N days before" (default 30), photos / PDFs saved in the business's own file store. Renew = new expiry, old copy kept as history. |
| 3 | **Pay** | Pay basis per person: **hourly, daily, weekly, monthly, yearly**. Rate, how often paid, and fixed allowances / deductions. Effective-dated: a raise from 1 March never rewrites February. |
| 4 | **Benefits** | A list the business defines; each one given to some staff, not others. Three kinds (§5): **money in salary** (housing, transport, food), **entitlement every N months** (air ticket every 12 or 24 months, annual leave days), **cover with an expiry** (medical insurance, life cover). A benefit can carry a reminder. |
| 5 | **Reminders & alerts** | One list of every date coming up: document expiry, insurance expiry, ticket due, contract end, probation end, plus free custom reminders per person. Dashboard tile "Staff — expiring soon", red for expired. Optional daily WhatsApp / email digest to the owner. |
| 6 | **Payroll run** | Pick the period → one row per person worked out from their pay basis, attendance (when used), allowances, overtime, deductions and advance recovery → review and edit → **Approve** posts one salary expense per person → **Pay** from cash / bank, one by one or all at once. Payslip to print or WhatsApp. |
| 7 | **Advances & loans** | Already exists as the staff ledger. HR adds "recover X per month" so the payroll run deducts it automatically. |
| 8 | **Attendance & leave** *(phase H3)* | Month grid: present / absent / half day / leave / holiday / week off, overtime hours. Leave types and balances. Needed for daily wages and unpaid-leave deduction. Optional clock-in on the POS for staff who sign in. |
| 9 | **End of service** *(phase H4)* | Gratuity / end-of-service accrual by country rule, final settlement on leaving (pending salary + leave encashment + gratuity − advances). |
| 10 | **Reports** | Staff list with papers status, expiry report, payroll register by month, salary cost by department / location, advances outstanding, ticket & benefit cost, attendance summary. |

---

## 3. Staff profile — data

`staff_profiles` — one row per person who is in HR (1:1 with `users`).

```sql
create table staff_profiles (
  user_id bigint primary key references users(id),
  business_id bigint not null references businesses(id),
  employee_code text,                       -- from the number series "staff" (EMP-0001), editable
  designation_id bigint references hr_designations(id),
  department_id bigint references hr_departments(id),
  location_id bigint references locations(id),   -- where they work (payroll by branch, salary cost per location)
  employment_type text not null default 'permanent',  -- permanent | temporary | contract | probation | part_time
  joined_on date, probation_ends_on date, contract_ends_on date,
  status text not null default 'active',    -- active | on_leave | resigned | terminated | absconded
  left_on date, leaving_reason text,
  date_of_birth date, gender text, nationality text,  -- nationality = country code (country master)
  address text, emergency_name text, emergency_phone text,  -- phone via normalizePhone (docs/06 §17)
  bank_name text, bank_account_name text, bank_account_no text, bank_iban text, bank_ifsc text,
  pay_method text,                          -- cash | bank | wallet (default for payroll Pay)
  photo_key text,                           -- attachments bucket, `<bid>/staff/<user_id>/…`
  notes text,
  meta jsonb not null default '{}',
  created_at, updated_at
);
create unique index on staff_profiles (business_id, employee_code) where employee_code is not null;
create table hr_designations (id, business_id, name, ...);   -- Manager, Cashier, Cutter, Driver… (editable list)
create table hr_departments  (id, business_id, name, ...);
```

- Photo and document files use the existing `attachments` table and storage (`ATTACHMENT_ENTITIES` gains `staff` and
  `staff_document`), so they go to whatever file store Super admin set for the business (docs/31) and are backed up
  with it. Max 5 MB, photos or PDF, signed links only — as today.
- Bank details are shown masked in the list; only `hrm.pay_details` sees them in full.

---

## 4. Documents with expiry

```sql
create table hr_document_types (
  id, business_id, name text,               -- Passport, Iqama, Visa, Work permit, Health card, Insurance card…
  has_expiry boolean default true,
  remind_days int default 30,               -- default lead time for this type
  renewal_category_id bigint references expense_categories(id),  -- renewal fee posts here (optional)
  is_required boolean default false,        -- "every staff must have one" → shows as Missing
  ...
);
create table staff_documents (
  id, business_id, user_id, document_type_id,
  number text, issued_on date, expires_on date, issued_by text,  -- issuer / country
  remind_days int,                           -- null = type's default
  status text not null default 'current',   -- current | replaced | cancelled
  replaced_by_id bigint references staff_documents(id),
  notes text, created_by, created_at, updated_at
);
```

- **Seeded types by country** (from the business country): Gulf — Passport, Iqama / Emirates ID / Civil ID, Visa,
  Work permit / labour card, Health card, Medical insurance, Driving licence; India — Aadhaar, PAN, Passport, Driving
  licence, Police verification. All editable.
- **Status** on screen: Valid · Expiring in N days (within its remind window) · Expired · Missing (required type with
  no current row).
- **Renew**: opens with the same type and number, new dates and new photo; the old row becomes `replaced` (history
  stays on the staff page). An optional **renewal fee** posts an expense ("for" that person, the type's category) in
  the same transaction — iqama renewal, visa fee, medical test cost become real expenses.

---

## 5. Benefits

The business keeps a list of benefit types; each staff member gets the ones that apply to them, with their own amount
and dates. Staff without a benefit simply don't have it.

```sql
create table hr_benefit_types (
  id, business_id, name text,               -- Housing, Transport, Food, Air ticket, Medical insurance, Annual leave…
  kind text not null,                       -- allowance | entitlement | cover
  -- allowance: paid with salary
  calc text,                                -- fixed | percent_of_basic
  -- entitlement: every N months
  every_months int,                         -- 12 = one ticket a year, 24 = every two years
  -- cover: has a policy with an expiry
  remind_days int default 30,
  expense_category_id bigint references expense_categories(id),  -- what its cost posts to
  in_gratuity boolean default false,        -- counts in end-of-service base (H4)
  ...
);
create table staff_benefits (
  id, business_id, user_id, benefit_type_id,
  amount numeric(18,4),                     -- allowance: per pay period or % ; entitlement: value cap (ticket up to 1,500)
  qty numeric(18,4),                        -- entitlement count (1 ticket, 30 leave days)
  provider text, policy_no text, cover_amount numeric(18,4), premium numeric(18,4),   -- cover
  starts_on date, ends_on date,             -- cover: policy dates → reminder; allowance: optional end
  next_due_on date,                         -- entitlement: when the next one is due (joining + N months, then last used + N)
  active boolean default true, notes text, ...
);
create table staff_benefit_uses (           -- a ticket given, a premium paid, a leave encashed
  id, business_id, staff_benefit_id, used_on date, amount numeric(18,4),
  expense_document_id bigint references documents(id),  -- the expense it posted (cancelling it voids the use)
  notes text, ...
);
```

How each kind behaves:

- **Allowance** (housing, transport, food, phone): added to the payroll run every period, fixed or % of basic. Shown
  as its own line on the payslip; posts into that person's salary expense (§7).
- **Entitlement** (air ticket, annual ticket to home country, uniform every 6 months): `next_due_on` drives a reminder
  "Ticket due for Ahmed in 20 days". **Mark used** records the date and cost; the cost posts as an expense "for" the
  person (category from the type, e.g. *Staff tickets*), and `next_due_on` moves on by N months. "Pay cash instead"
  is the same with the amount going through payroll or paid now.
- **Cover** (medical insurance, life insurance): provider, policy number, cover, premium, start and **expiry** →
  reminder before expiry. Paying the premium posts an expense (*Staff insurance*), optionally "for" the person.

Iqama is a **document** (§4) because it is an ID with a number; its renewal cost is still an expense. Insurance is a
**benefit of kind cover** because it has a provider and a premium. Both show in the same reminders list (§6), so to the
owner they look alike.

---

## 6. Reminders and alerts

One query, no new background state: every upcoming date from

| Source | Date | Lead time |
|---|---|---|
| Staff documents (current) | `expires_on` | row's `remind_days` → type's → 30 |
| Required document types | missing | always |
| Benefits of kind cover | `ends_on` | type's `remind_days` |
| Benefits of kind entitlement | `next_due_on` | type's `remind_days` |
| Staff profile | `contract_ends_on`, `probation_ends_on` | 30 days (Settings) |
| Custom reminders | `due_on` | own lead time |
| *(optional)* | birthday, work anniversary | 0–7 days |

```sql
create table staff_reminders (              -- free reminders: "Medical test", "Salary review", "Return company phone"
  id, business_id, user_id, title text, due_on date, remind_days int default 7,
  repeat_months int,                         -- null = once
  done_at timestamptz, done_by bigint, notes text, ...
);
```

Where they show:

- **Dashboard tile "Staff — attention"** (`widget.hrm`, needs `hrm.view`): counts of Expired · Due in 7 days · Due in
  30 days, the top five rows, and a link to the full list. Expired in red, due soon in amber.
- **HR › Reminders** page: the full list with filters (type, staff, location, window), and the action that fits each
  row — Renew, Mark used, Mark done, Snooze.
- **Staff page**: a coloured strip at the top ("Iqama expires in 12 days").
- **Top bar badge** on the HR menu with the expired + due-in-7 count.
- **Daily digest** (job `hrm_daily`, light class, run by the VPS `billing-cron.timer` like `rental_daily`): once a day
  per business with HR on, if there is anything new in the window, one WhatsApp (when the module is on) or email to the
  owner / users holding `hrm.reminders.notify`. It also rolls repeating custom reminders forward. Sent once per item
  per stage (30 days, 7 days, expired) — kept in `meta.notified` on the row, so no notifications table is needed.

---

## 7. Pay and payroll

### 7.1 Pay structure

```sql
create table staff_pay (                    -- one row per change; the row in force on a date is used
  id, business_id, user_id,
  effective_from date not null,
  basis text not null,                      -- hourly | daily | weekly | monthly | yearly
  rate numeric(18,4) not null,              -- per hour / day / week / month / year
  pay_cycle text not null,                  -- weekly | fortnightly | monthly | yearly  (how often a run pays them)
  hours_per_day numeric(6,2) default 8, days_per_month_rule text default 'calendar',  -- calendar | fixed_30 | fixed_26 | working_days
  overtime_rate numeric(18,4),              -- per hour; null = (rate per hour × business OT multiplier)
  salary_category_id bigint references expense_categories(id),   -- default "Salaries & wages"
  notes text, created_by, created_at
);
create table staff_pay_items (              -- fixed deductions / extra earnings outside benefits (loan EMI, mess charge)
  id, business_id, user_id, kind text,      -- earning | deduction
  name text, amount numeric(18,4), calc text default 'fixed', starts_on date, ends_on date, active boolean, ...
);
```

Daily-wage staff: basis `daily`, cycle `weekly` (or monthly). Yearly: basis `yearly` paid once a year or per month
(rate ÷ 12) — the run works out the period's share.

### 7.2 A payroll run

```sql
create table payroll_runs (
  id, business_id, location_id null,        -- null = all locations
  run_no text,                               -- number series "payroll" (PR-2026-11-001) via nextNumber()
  cycle text, period_from date, period_to date, pay_date date,
  status text not null default 'draft',      -- draft | approved | paid | cancelled   (paid = every line paid)
  totals jsonb, created_by, approved_by, approved_at, ...
);
create table payroll_lines (
  id, run_id, business_id, user_id,
  basis text, rate numeric(18,4), units numeric(18,4),   -- days / hours / weeks worked, or 1 month
  gross numeric(18,4), deductions numeric(18,4), advance_recovery numeric(18,4), net numeric(18,4),
  breakdown jsonb not null,                  -- [{type:'basic'|'allowance'|'overtime'|'commission'|'deduction'|'unpaid_leave'|'advance', name, amount}]
  expense_document_id bigint references documents(id),   -- set on approve
  notes text
);
create unique index on payroll_lines (business_id, user_id, period_from) where /* run not cancelled */ ...;
```

Steps on screen (HR › Payroll › New run):

1. **Pick** cycle and period (this month / last week / custom), location (or all), pay date. The staff whose cycle
   matches and who were active in the period are listed; joiners and leavers are pro-rated.
2. **Worked out per person** (server, `decimal.js`):
   - monthly: `rate × (days in period they were employed ÷ days in month)` − unpaid leave days × day rate
   - daily: `rate × days present` (from attendance when H3 is on; else days typed in the row)
   - hourly: `rate × hours`; weekly: `rate × weeks`; yearly: `rate × period share`
   - + allowances (benefit kind allowance), + overtime hours × OT rate, + commission pending (optional tick, from
     modules/commissions.md), + extra earnings
   - − fixed deductions, − **advance recovery** (their staff-ledger advance, up to the "recover per month" amount set on
     them; editable per row)
3. **Review** grid — every number editable with a note; totals at the bottom; Save keeps it as draft.
4. **Approve** (`hrm.payroll.approve`) — in one transaction, per line:
   - one **unpaid salary expense** "for" the person, `meta.payrollRunId` / `meta.salaryMonth`, category from their pay
     row. This is the same posting as today's Post salaries (`postSalariesTx`): **Dr salary head, Cr staff ledger**.
     Allowances with their own expense category post as separate expense rows so expense reports split *Salaries*,
     *Housing allowance*, *Transport* if the business wants it (setting; default all-in-one).
   - advance recovery = `applyStaffAdvance` (the advance they took is set against the new salary).
   - a closed period (Lock books) refuses the run, like every other posting.
5. **Pay** — per row or **Pay all**: pick cash / bank account; one payment out per person through
   `allocateStaffPayment` (clears the salary, any extra becomes an advance). Cash from the drawer goes to the open
   register like other expenses. Later: bank transfer file (WPS SIF for UAE / Saudi Mudad, bank bulk CSV for India).
6. **Payslip** — `/print/payslips/[lineId]` under `(print)`, plus WhatsApp share to the person's mobile, with the
   breakdown, the period, net paid and balance.
7. **Cancel a run** (before or after pay) cancels its expenses; payments already made stay on the person's ledger as
   an advance — same rule as cancelling a salary expense today.

Today's **Post salaries** button on `/accounts` stays for shops without HR. With HR on it opens the payroll run instead.

---

### 7.5 Salary due (from Expenses)

Picking a salary head in Add expense, or the Salary due button on the Expenses list, lists everyone with pay set. Each row shows the last paid date, the day it covered, and what is due:
- daily / hourly / weekly pay: from the day after up to today;
- monthly / yearly pay: the next whole month ("Pay early" if it isn't over).

Paying is a one-person payroll run, approved and paid in one transaction. It shows on the payslips and in Payroll, and no run, Salary due or Post salaries pays those days again. Mock-up: docs/mockups/hrm-salary-due.html.

### 7.6 Deduction rules and Government dues — built

Mock-up: docs/mockups/hrm-deductions.html. One list of rules for the whole business (HR settings › Deduction rules);
every payroll run applies each rule to everyone it fits. Code: `lib/deduction-calc.ts` (pure, tested),
`lib/deduction-presets.ts` (starter rule → business rule, tested), `services/deductions.ts`,
`services/deduction-starters.ts` (super admin), posting in `services/payroll.ts` `approveRunTx`.

**A rule** (`hr_deduction_rules`): name and short name (the grid column); what it is **worked out on** (basic after
unpaid leave, any allowance type, all allowances, overtime, extra earnings — all four = gross); **how**: a percent
(taken from salary % and business pays on top %), a fixed amount a month (each side), or **slabs** on the base (what is
taken from salary a month); the base **at least / at most** a month; rounding (nearest, up, exact); **applies only if**
— nationality is / isn't (codes from the HR profile), gross up to / from a month, location, employment type, months of
the year; starts / ends; due by (day of the next month); **owed to** (a Provisions & Payables ledger, made with the rule
if not picked) and the **business share head** (an expense head, made if not picked). Limits and fixed amounts are a
month's figure, shared out for a run shorter than a month (days ÷ 30.44).

**Country starter rules** (`deduction_starter_rules`, a platform table with no business_id, read from the control
database). The super admin keeps them in **Super admin › Payroll rules**, a tab per country: + New rule, Edit (the same
figures as a business rule, without location or dates), Retire / Bring back. Each has a **key** that never changes
(`in_pf`); a business's copy keeps it in `hr_deduction_rules.preset`. The base can name an allowance by words
(`named:housing|hra|accommodation|rent`, a word of 3 letters or fewer must stand alone): it becomes the business's
first allowance type with one of them, or is left out. "Owed on" and "business share head" are names: the business
gets a ledger / head of that name (found, or made). "Turned on when loaded" off = added turned off (GPSSA).
A business loads its country's active starter rules the first time the tab opens; "Load … rules again" adds missing or
deleted ones and puts the starter figures back on the ones it has, keeping on/off and accounts. A change by the super
admin reaches a business only when it loads again — runs and rules already there don't change. Migration 0068 seeds:
- India: PF 12% + 12% on basic (+ a DA allowance type if there is one), base at most ₹15,000; ESI 0.75% + 3.25% on
  gross, only if gross ≤ ₹21,000, rounded up; professional tax as the Karnataka slab (₹200 from ₹25,000 gross).
- Saudi: GOSI for Saudi nationals 9.75% + 11.75% on basic + housing, base SAR 1,500 – 45,000; GOSI for other
  nationalities, the business pays 2%. Both owe to "GOSI payable".
- UAE: GPSSA for UAE nationals (11% + 12.5% on basic + housing), added turned off. Other countries: none until the
  super admin adds them.

**Gross or CTC** (`businesses.settings.hrPay.salaryIs`, default gross): with CTC the business share comes out of the
typed salary first (a `ctc` part), gross = salary − business share, and gross conditions are checked again on that.

**Per person:** the staff page's *Deductions* card shows each rule on this month's pay, or why it doesn't apply; *Turn off
for <name>* (`staff_deduction_optouts`, with a reason). Their own deductions (loan, fine) work as before.

**On a run:** each line keeps `statutory` (the part of `deductions` the rules took) and `employer`, and one
`payroll_line_deductions` row per rule (base, from salary, business share) — Government dues are summed from these.
Payslip parts: `statutory` (in deductions, with its base), `employer` (shown under "Paid by the business on top", not in
gross or net). The grid has a column per rule, Other, Business pays and Total cost.

**Posting on approve** (runs approved before this are not changed):
- the salary expense is gross − their own deductions (as before, but statutory is no longer taken off the cost);
- a journal Dr their staff ledger, Cr each rule's payable for what the rules took; the expense stores it
  (`meta.creditJournalId`, `meta.onAccount` = statutory) so only net is left to pay from the run;
- the business share: one expense per rule and location per run under its head (Cr Expenses Payable) plus a journal
  Dr Expenses Payable, Cr the rule's payable, settled the same way. The location is the people's own (as for their
  salaries), so Profit & loss by location carries each location's share;
- cancelling the run cancels all of them (and their journals).

In the books (`tests/hrm-books.test.ts`): salary, business share, benefits paid and fees are ordinary expenses, so they
show in Expenses and the expense reports, in Reports › Profit & loss and in Accounts › Profit & Loss under their heads;
the staff ledger holds an advance until it is set off; the rule's payable clears when dues are paid; the trial balance
stays level.

**Government dues** (`/staff/dues`, `hrm.pay_details`; paying needs `hrm.payroll.pay`): owed per rule per month (the
month a run's period ends), from approved / paid runs; paid = money paid out of the rule's payable ledger, set against
the oldest month first; red when past the due day. **Pay** posts a PV out of the payable ledger (Money window row,
`partyKind: ledger`). **Detail** lists each person (gross, base, from salary, business share) with a CSV to upload by
hand. Report: Reports › Staff & HR › *Government deductions*.

Not here: income tax on salary (TDS), filing returns on government portals, state slabs other than Karnataka.

## 8. Attendance and leave (phase H3) — built

Mock-up: `docs/mockups/hrm-attendance-leave.html`. Code: `lib/attendance-calc.ts` (pure rules, tested),
`services/attendance.ts`, `attendance-actions.ts`, `components/hrm/AttendanceGrid.tsx`, `Leave.tsx`, `ClockButton.tsx`.

**Decided (with the owner, 2026-11-28):**
1. A day nobody marked counts as **worked** — only what was different is marked. `hr_attendance` keeps a row only for
   absent / half / leave days, or a day with hours, overtime, clock times or a note.
2. **Week-off days per person** (`staff_profiles.week_off_days`, 0 = Sunday), default none, and **holidays**
   (`hr_holidays`, business-wide or one location). A daily wage isn't paid on them unless they worked (a "W" cell);
   a monthly salary doesn't change. Leave skips them.
3. **Clock in / out** in the top bar for staff who sign in (`hrm.attendance.clock`, Cashier and Cutter by default) —
   never required. It sets today's in / out and hours.
4. **Leave year = January–December.** Unused days carry over up to the type's carry-over — only from a year the person
   had already joined (joining date set) and the type existed. A person's given / carried days can be changed
   (`staff_leave_balances`).

**Statuses:** `present | absent | half | leave`. A half day with a leave type = half worked, half on that leave; without
one the other half is unpaid. Leave without a type counts as unpaid.

**Leave:** book (person, type, from / to, half day, reason, Approve now ticked) → counts working days only, refused when
it goes past the balance (waiting requests count) or overlaps other leave; one calendar year per booking. Approve fills
the grid (`leave` / `half` rows with the request id); cancel takes them out (a day with clock times stays as worked).
The grid won't change a booked-leave day — cancel the leave instead. Days in a payroll run that is approved can't be
changed (marks, leave approve / cancel).

**Payroll reads it** (runs, Salary due): over the days each person was employed and had pay —
daily units = worked + paid leave + days off worked; hourly = hours typed, else hours a day × what was worked;
monthly / weekly / yearly unpaid days = absent + unpaid leave + ½ × plain half days; overtime = the day's overtime.
The row shows a **from attendance** chip and stores the summary (`payroll_lines.attendance`). A figure typed on the run
wins (`payroll_lines.typed`); **↺ attendance** puts attendance's back. Work out again re-reads attendance for rows
not typed.

**Seeded leave types by country:** Gulf — Annual 21 (UAE 30, carry 10), Sick 10, Emergency 3, Unpaid; India — Casual 12,
Sick 12, Earned 15 (carry 30), Unpaid; others — Annual 14, Sick 10, Unpaid.

**Not in H3:** shifts and late marks, leave asked for by staff themselves, entitlement pro rata for a mid-year joiner,
clock-in location capture.

## 9. End of service and leaving (phase H4) — built

**Legal caveat.** The starting figures below come from general knowledge of each country's labour law, not from a
lawyer. Labour law changes (for example India's new labour codes may change the ₹20 lakh cap and the five-year rule;
for the UAE we assume resigning no longer reduces the amount). Every figure is editable, and the screens say to check
the rule with an adviser.

**Rule** (`hr_eos_rules`, one per business; HR settings › End of service). Rules are Saudi, UAE, India, Custom and
None. The business's country picks the default; any other country starts with None. The settings page shows a worked
example (wage 3,000, six months to fifteen years) so typed figures can be checked.

| Rule | Days of wage a year | Resigning | Nothing under | Day = month ÷ | Cap |
|---|---|---|---|---|---|
| Saudi | 15 for years 0–5, 30 after | nothing under 2 y, ⅓ for 2–5, ⅔ for 5–10, all from 10 | — | 30 | — |
| UAE | 21 for years 0–5, 30 after | full amount | 1 year | 365 ÷ 12 | 24 months' wage |
| India | 15 | full amount | 5 years | 26 | ₹20,00,000 |
| Custom | 15 | full amount | 1 year | 30 | — |

- Service = days from joining to the last day (both counted) ÷ 365. Part years count pro rata, except India, which
  counts completed years (more than six months counts as a year).
- **Wage** = basic as a month plus allowances ticked *Counts for end of service* (`hr_benefit_types.in_eos`). Housing is
  ticked by default in Saudi; UAE and India use basic only. Converting to a month: yearly ÷ 12, weekly ÷ 7 × 30,
  daily × 30, hourly × hours a day × 30.
- **Leave not taken** is paid out for types ticked *Paid out on leaving* (`hr_leave_types.encash`). Annual and Earned
  leave are ticked by default. The value is the monthly wage ÷ 30 for each day. This year's days are earned day by day:
  days a year × days served this year ÷ days in the year, plus days carried over, less days taken. Other leave lapses.

**Final settlement** (`staff_settlements`, number series `FS-`). **Leaving…** on the staff page asks for the last day,
the reason (Resigned / Ended by us / Contract ended) and a note, then opens a draft sheet. The sheet has these lines:
1. Salary from the day after they were last paid to the last day. It is worked out as a payroll line, with attendance
   where it applies. If they are already paid to or past the last day, the line shows 0 with a note.
2. Leave not taken.
3. End of service, with its working.
4. Amounts added and deductions (an air ticket, notice pay, a uniform not returned).
5. Less any advance on their staff account that is not yet set off.

While the sheet is a draft, Edit types over the leave, end of service or advance amount (↺ puts the worked-out amount
back), and changing the last day or reason works everything out again. A sheet with a total below 0 cannot be approved.

**Approve** works the sheet out again, then posts it in one transaction:
- the salary as a one-person payroll run;
- leave, end of service and amounts added as expenses for the person, under *Leave encashment*, *End of service
  benefits* (*Gratuity* in India) and *Staff benefits*; deductions come off the largest of these first;
- the advance set off against those documents.

Approving also sets the person's status, last day and reason, and turns off their sign-in. **Pay** makes one payment on
the staff ledger for each document. **Cancel** cancels the run and the expenses; money already paid stays on the staff
account, and the person's status stays as it is. A draft can be deleted. **Print** gives an A4 sheet with the working
and a line for the person's signature. Only one open settlement is allowed per person.

**End of service owed** (`/staff/end-of-service`, `hrm.pay_details`) lists everyone still working (or on leave) who has
pay set. For each it shows service, wage, leave days left and their value, and the amount if ended by us and if they
resign, as on any chosen day, with totals. It is worked out on the page and not posted.

**Not built:** a monthly provision journal (decided 2026-11-29 — left out). Self-service, bank files and reports are §9a.

## 9a. My HR, bank files, HR reports and AI (phase H4, rest) — built

**My HR** (`/my-hr`, avatar menu › *My HR — payslips & leave*, and the Staff & HR menu). Needs `hrm.self`, which every
role has by default. Everything on it is read for `session.user.id` only — never an id from the page.
- Payslips (last 12 approved or paid) with what is still owed, and Print (the payslip print checks the line is theirs).
- This month's attendance, leave left, their leave requests, their papers (numbers masked to the last four), salary
  advance and its recovery, bank shown as `IBAN …1234`.
- **Ask for leave** (F2): always for themselves, always waiting for a manager; the same balance and overlap rules as
  the manager's Book leave. **Take back** while it waits. They can't edit attendance or clock times.

**Bank files** (payroll run › *Bank file*, approved or paid runs, `hrm.payroll.pay`). Pure builder in `lib/bank-files.ts`.

| Format | What |
|---|---|
| UAE WPS (SIF) | EDR line per person (labour card no., routing code, IBAN, period, days, fixed / variable, leave days) + SCR line (employer MOL no., bank routing code, date / time, month, count, total, AED). File `employer + YYMMDDHHMMSS.SIF`. |
| Saudi bank payroll (CSV) | Name, code, Iqama / ID, IBAN, bank, basic, housing, other earnings, deductions, net |
| India bulk NEFT (CSV) | Beneficiary, account, IFSC, amount, narration |
| Plain CSV | Everything, for any other bank |

- Employer ID, routing code, debit account and which paper type holds the labour card / Iqama number are saved once
  (`businesses.settings.hrBank`). The person's own routing code is a new HR profile field (`staff_profiles.bank_routing`).
- People missing a detail the format needs are listed with the reason and left out — never guessed.
- The SIF layout was written from general knowledge of the format: **check the first file with the bank.**

**HR reports** — group *Staff & HR* on the reports hub (`lib/services/reports/staff.ts`): payroll register, salary
cost (by location / department / designation, month columns), staff advances, benefit cost, end of service owed
(these five need `hrm.pay_details`); attendance summary, leave balances, papers & expiry, staff list (`hrm.view`; the
staff list shows pay only with `hrm.pay_details`).

**AI tools** (docs/26): reads `staff.list`, `staff.alerts`, `leave.requests`, `leave.balances`, `attendance.summary`,
`payroll.runs`, `my_hr.read`, and every HR report through `run_report`; writes `leave.book`, `leave.decide`
(`hrm.attendance.manage`), `leave.ask`, `leave.take_back` (`hrm.self`), `reminders.add` (`hrm.manage`). Approving or
paying payroll, final settlements and pay changes are never offered to an assistant.

## 10. Permissions (`hrm.*`, module `hrm`)

| Key | What |
|---|---|
| `hrm.view` | Staff profiles, documents, reminders (without pay) |
| `hrm.manage` | Add / edit staff profiles, documents, benefits, reminders |
| `hrm.pay_details` | See and edit pay, bank details, payslips of others |
| `hrm.payroll.create` | Make and edit draft runs |
| `hrm.payroll.approve` | Approve (posts the expenses) and cancel runs |
| `hrm.payroll.pay` | Pay salaries (also needs `expense.pay`) |
| `hrm.attendance.manage` | Mark attendance, approve leave (H3) |
| `hrm.settings` | Designations, departments, document / benefit / leave types, country rules |
| `hrm.reminders.notify` | Receives the daily digest |
| `hrm.self` | My HR: their own payslips, papers, attendance and leave, and ask for leave. On for every role by default (§9a) |

Adding a person without sign-in stays under the existing `user.create` (core). Roles and permissions are only asked
for when **Can sign in** is on.

## 11. Screens

- **Menu:** *Staff* (top level when HR is on): Staff · Reminders · Payroll · Attendance (H3) · Reports · Settings.
- **Staff list** (`PageHeader` + `Toolbar` + grid): photo, name + code, designation, location, type (Permanent /
  Temporary…), Sign-in Yes/No, papers status chip (✓ / ⚠ 12 days / ✕ expired / missing), pay basis. Filters in the URL.
- **New / edit staff** (`EditorLayout`): sections Basic · Sign-in (toggle; roles and locations only when on) · Job ·
  Pay · Benefits · Documents · Bank · Emergency. A no-login helper can be saved with just a name and mobile.
- **Staff page** (`RecordHeader`): photo, alert strip, tabs Profile · Documents · Benefits · Pay & payslips · Ledger
  (the existing staff statement) · Attendance · Reminders.
- **Reminders**, **Payroll runs** list + run editor (grid), **Payslip** print.
- Mock-ups first (`docs/mockups/hrm.html`), as with the other modules.

## 12. What we take from aipos (Essentials module)

aipos has the stock UltimatePOS **Essentials** add-on (`Modules/Essentials`) and nothing custom. It has **no** iqama /
passport / insurance fields, no expiry dates or alerts, no gratuity, no advances / loans, no overtime, and leave never
reduces pay. So §4–§6 and §9 are new here; the rest takes the good ideas and fixes the weak ones.

| aipos | Here |
|---|---|
| Staff are `users`; `allow_login = 0` = no password (`ManageUserController`) | Same idea (§1), but no Auth account at all and no email / role needed |
| Profile columns on `users` (dob, gender, blood group, `id_proof_name/number`, `bank_details` JSON) | `staff_profiles` 1:1; IDs become proper documents with expiry (§4) |
| Department / designation as `categories` taxonomies | `hr_departments`, `hr_designations` |
| `essentials_salary` + pay period `month / week / day`; `pay_cycle` stored, never used | Five bases incl. hourly and yearly, cycle actually used, effective-dated history (§7.1) |
| Weekly = always 4 weeks; daily = days in month whatever attendance says | Period share worked out from real dates; daily from attendance (§7.2, §8) |
| Allowances / deductions table + pivot to users; fixed or % of basic; dated = one-off for that month | Kept as benefit kind *allowance* + `staff_pay_items` with start / end dates |
| Commission and sales-target slabs auto-added as allowances | Optional "include pending commission" tick, from our commissions ledger |
| Payroll = `transactions.type='payroll'`, `expense_for = user`, month as `YYYY-MM-01`; groups = batches | Payroll lines post real **expense** documents through the staff ledger; `payroll_runs` = the batch |
| Net pay worked out in the browser; server trusts `final_total` | Server works out every number with `decimal.js`; edits are saved as notes on the line |
| Payroll not an expense, no double entry, P&L line filtered by the employee's location | Salary is an expense (Dr salary head, Cr staff ledger) at the run's location — in P&L, expense reports and cash book |
| Payment reuses the purchase-payment number series | Payments through `allocateStaffPayment`; advances set off automatically |
| Shifts with grace windows, location capture, auto clock-out every 30 min (stamps run time — bug) | H3: simple grid first; optional POS clock-in; shifts later if a shop asks |
| Leave types with `max_leave_count` (never enforced); payroll counts pending and cancelled leave | Balances enforced; only approved leave counts; unpaid leave deducts |
| `essentials_documents` = a shared file drive, no expiry, not tied to an employee | Documents belong to the person, have expiry, renew history, fee as expense |
| Reminders = calendar entries only, nothing sent | Reminders drive the dashboard tile and a daily WhatsApp / email digest (§6) |
| Settings as JSON on `business.essentials_settings` | Settings › HR, in the business settings JSON as other modules do |

## 13. Phases

| Phase | Scope | Migration |
|---|---|---|
| **H0** core | `users.auth_user_id` nullable; "Can sign in" toggle; Users → Staff naming; no-login staff in every person picker | 0062 (shared with H1) |
| **H1** people & papers | Module `hrm`, permissions, staff profile + photo, designations / departments, documents with expiry + renew + fee, custom reminders, Reminders page, dashboard tile, staff-page strip, daily digest job | 0062 |
| **H2** pay | Pay structure (5 bases, effective-dated), benefits (allowance / entitlement / cover) with uses → expenses, payroll run → salary expenses via staff ledger, advance recovery, Pay all, payslip print + WhatsApp, payroll register report | 1 |
| **H3** attendance & leave | Attendance grid, leave types / balances / requests, holidays, optional POS clock-in, payroll reads it | 1 |
| **H4** leaving & extras — built | End of service by country, final settlement (0065); My HR, bank / WPS files, HR reports set, AI connector tools (0066) | 2 |
| **Deductions** — built | Deduction rules with country presets, gross / CTC, per-person off, posting to payables and the business share, Government dues, report (§7.6) | 0068 |

Each phase updates docs/17-implementation-status.md in its commit, and adds its keys to `auth/permissions.ts` +
`pnpm db:seed`.

## 13a. Open questions for the owner

1. ~~Salary in the expense reports~~ — decided 2026-11-28: one expense per person under *Salaries & wages* (or the head on their pay row); allowances stay inside it.
2. Daily-wage staff: attendance from the grid only, or should a cashier mark it on the POS?
3. ~~Which country rules first for end of service~~ — decided 2026-11-29: Saudi, UAE and India, plus Custom and None (§9).
4. Staff payslips on WhatsApp — decided 2026-11-28: a WhatsApp button opens a chat to their mobile with the payslip figures (no link: payslip pages need a sign-in). Iqama-expiry messages to staff are still open.
