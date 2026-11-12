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
  source_type text not null, source_id bigint not null,   -- document | payment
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
