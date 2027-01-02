# Module — Staff Commissions

Idea from Quikpair (`docs/COMMISSION_SYSTEM.md`: `commission_rules`, `commission_entries`, `commission_payouts`, `CommissionService` with sync-to-target deltas). Replaces aipos's single `users.cmmsn_percent` + `transactions.commission_agent`.

## Concept
| Table | Purpose |
|---|---|
| `commission_rules` | Per user × module: basis, % or fixed, active. Rules are deactivated, never deleted. |
| `commission_entries` | The ledger: every earned/reversed amount, who, when, from which document/payment; rate & basis **snapshotted** so later rule changes never rewrite history. |
| `commission_payouts` | Money actually handed to staff (an expense + payment out). |
**Pending balance = Σ entries − Σ payouts.**

## Rules
- Modules: `sale`, `production` (per batch, optional), `lane_collection`, **`repair`** (doc 25: earner = the job's technician at delivery; bases `labour` (Σ service lines), `bill_total`, `profit` (bill − part cost), `paid`; earned at `delivered_at`; returns on the job bill write signed deltas), **`rental`** (earner = creator; basis bill total or paid; deposits never count).
- Used phones sold through the POS are ordinary sales; a rule can be limited to used products (`product.is_used`).
- Bases:
  - `order_total` — earned when the sale is finalised (exc. tax, after discounts, minus returns).
  - `order_paid` — earned as money comes in; grows with each payment, shrinks on refunds; entries dated at the **payment moment** (a July instalment on a June sale is July commission).
  - `payment_collected` — separate commission for whoever **collects** each payment (`payments.created_by`), stackable on top of a job basis — pays the van rep for collecting, not only for selling.
  - `profit` — % of gross profit of the sale (FIFO COGS available) — good for wholesale.
  - `product_category` overrides (v1.5): different % per category/brand.
- `rate_type`: `percentage` | `fixed` per document/payment.
- Job bases are mutually exclusive per module per user; `payment_collected` stacks.
- Earner: sale → `documents.created_by` or explicit `commission_agent_id` (business setting `commission_agent_mode`: logged_in_user | selected_user | dedicated_agents — aipos `sales_cmsn_agnt`).

## Accrual engine (`lib/services/commissions.ts`)
- **Sync-to-target**: after any change to a sale/return/payment, recompute what each rule *should* have produced for that source and insert a signed **delta** entry if the ledger disagrees. One idempotent path handles edits, cancellation, un-cancel, reassignment, price changes, returns.
- Payment-collection entries: one per payment per rule (unique `(payment_id, rule_id)`); deleting a payment writes an offsetting entry.
- Runs in the same DB transaction as the document/payment service (cheap: one source at a time).
- No backfill: rules affect only mutations after activation (optional "recalculate period" admin action).

## Data model
```sql
create table commission_rules (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  user_id bigint not null references users(id),
  module text not null,                     -- sale | production | lane_collection
  basis text not null,                      -- order_total | order_paid | payment_collected | profit
  rate_type text not null,                  -- percentage | fixed
  rate numeric(12,4) not null,
  category_id bigint references categories(id),   -- optional override scope
  is_active boolean not null default true,
  created_at timestamptz not null default now(), deactivated_at timestamptz
);
create table commission_entries (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  user_id bigint not null references users(id),
  rule_id bigint not null references commission_rules(id),
  basis text not null, rate_type text not null, rate numeric(12,4) not null,   -- snapshot
  source_type text not null, source_id bigint,   -- document | payment; empty only on an entry from a shop PC with an older app (sync, docs/18 §7b)
  base_amount numeric(18,4) not null, amount numeric(18,4) not null,          -- signed
  entry_date date not null,
  note text, created_at timestamptz not null default now()
);
create index commission_entries_user_date_idx on commission_entries (user_id, entry_date);
create unique index commission_entries_payment_rule_uq on commission_entries (source_id, rule_id) where source_type = 'payment';
create table commission_payouts (
  id bigint generated always as identity primary key,
  business_id bigint not null references businesses(id),
  user_id bigint not null references users(id),
  amount numeric(18,4) not null, paid_on date not null,
  expense_document_id bigint references documents(id),    -- created as an expense (category 'Staff commission')
  payment_id bigint references payments(id),
  period_from date, period_to date, note text,
  created_by bigint references users(id), created_at timestamptz not null default now()
);
```

## Screens / reports
- Users → Commission rules (per user).
- **Staff commission report**: per user: earned (by basis), reversed, payouts, pending; drill to entries with source links; period filter; export.
- Payout: pick user → shows pending → amount → creates expense + payment → entry in payouts.
- Sales representative report (aipos) becomes a view over this: sales, collections, commission, expenses per rep.

## Permissions
`commission.rules.manage`, `commission.view_own`, `commission.view_all`, `commission.payout`.

## Status — v1 built 2026-11-12 (migration 0034)
Code: `lib/commission-rules.ts` (modules, bases), `db/schema/commissions.ts`, `services/commissions.ts` (engine, rules, payouts, reads), `app/(app)/commissions/*` (staff list with period + Pay, entries grid, rules), report `staff-commission` (`services/reports/commissions.ts`). Gated by `enabled_modules.commissions`; keys `commissions.view_own`, `commissions.view_all`, `commissions.rules.manage`, `commissions.payout`, `commissions.report` (prefix = module key so the module gate applies; the spec's `commission.*` names were renamed for that). Technician and Cashier roles get `commissions.view_own`.

What v1 does, and the choices made where this spec is silent:
- Modules `sale`, `repair`, `rental`; bases `order_total` (sale) / `bill_total` (repair, rental), `profit` (sale, repair) and `labour` (repair). All before tax, after discounts, minus final returns (money-only credit notes too); delivery / other charges are not commissionable. `labour` = lines whose item does not track stock. `profit` = that minus the FIFO cost on the stock ledger (also found through the line for a merged invoice), never below 0. `fixed` = the rate once per bill while its base is above 0.
- Earner: sale → `documents.created_by` (no agent picker yet); repair → the job's technician at delivery (none = no commission; refurbish jobs never earn); rental → the rental's creator. One active rule per person per module: a new rule closes the old one.
- The rules that count for a bill are those in force at its billing / delivery moment, so there is no backfill and later returns / cancels reverse with the same rules after a rule change.
- **Merging invoices keeps the original earners** (decided 2026-11-13). Before a bill's lines move, `freezeMergeBases` stores what it earns on in its `meta.commissionBases`. The merged-away bill keeps earning on that, under its own maker's rules, while the kept invoice stands. The kept invoice earns only on the rest (its bases less the frozen parts). Cancelling the kept invoice reverses every merged bill's commission too. A later return on the kept invoice lowers the kept invoice's own part only, even when the returned line came from a merged bill.
- `syncDocumentCommissions` runs in `saveSaleTx` (final), `editFinalSaleTx`, `cancelSaleTx`, `createSaleReturnTx`, `cancelReturnTx`, `mergeSalesTx` and repair `deliver`. The first entry is dated on the billing / delivery day; later deltas on the day they happen. Each entry snapshots module, basis, rate type and rate.
- Payout: amount ≤ pending (advisory lock per person); creates a final expense in category "Staff commission" (created if missing) for the staff member, paid now (needs `expense.pay` too), and a `commission_payouts` row. A payout whose expense is cancelled stops counting.
- Not built: `payment_collected` (credited to who took the money), repair `paid`, `production`, `lane_collection`, category overrides, used-phones-only rules, the sales-representative view.

## Quikpair parity additions (2026-11-13)
- **Sales agent** (`documents.commission_agent_id`, SQL in the products agent's `sql-products.sql`): `settings.commissions.agentMode` = `logged_in_user` (default — the biller earns), `selected_user` (pick any staff) or `dedicated_agents` (only users flagged *commission agent*). Picker on the POS customer strip ("Agent: me") and in the sale form's More options; validated in `saveSaleTx` (`agentFor`). A sale earns for `commission_agent_id ?? created_by`. Mode set on Commissions › Rules (`commissions.rules.manage`).
- **On / off (2027-01-02):** *Sales agents on bills* (Settings › Sales agents & commission, or Commissions › Rules). Off = no agent box anywhere. On = picked on the normal POS, the simple POS, the bill screen and menu links (docs/41 §4a). An order keeps its agent and its bill goes to them; one who can't be picked any more is left off (`agentOrNull`), so an order can always be billed. Purchases have no agent.
- **Seeing an agent's sales:** agent filter on Sales, *Sales agent* on the bill page, and the report *Sales by agent* (`sales-agents`): bills, sales, returns, profit and commission per agent, or every bill.
- **Basis "Bill total, when paid"** (`order_paid`): bill total before tax × paid share (1 − due ÷ (grand − returns)). Re-synced from `documents.refreshPaid` whenever money on a sale changes (only if the business has such a rule); entries dated on the latest payment day. A fixed amount is earned once the bill is fully paid.
- **Recalculate period** (`commissions.recalculate`, ≤ 366 days, advisory lock): re-syncs every sale billed in the range; a bill with no rule in force for its earner when billed takes the earner's active rule (note "Recalculated"), which then keeps counting for that bill. Idempotent. Merged bills keep `freezeMergeBases`.
- **Statement** `/commissions/statement?user=&from=&to=` (print): opening, each entry and payout, running balance, closing.
- Tests: `tests/commissions.test.ts` (agent, when paid, recalculate).

## Rental agent and used-only rule (2026-11-13)
- A rental can name its commission agent (`rental_orders.commission_agent_id`); it is copied to the rental's bills and the rental earner is the agent, else whoever made the rental.
- A sales rule can be "Only used / second-hand items" (`commission_rules.used_only`): its base is only the bill's `products.is_used` lines (their share of the header discount comes off; profit uses their cost). It sits beside the person's normal sales rule — saving one replaces only the rule of the same kind.

