-- A contact payment can clear the contact's opening balance (modules/payments.md §3): the part set against it is kept
-- on the payment, so deleting the payment gives it back. Opening still owed = contacts.opening_balance − Σ opening_amount.
-- Advance (money held for the contact) = amount − opening_amount − Σ allocations. Safe to re-run.
alter table payments add column if not exists opening_amount numeric(18,4) not null default 0;
--> statement-breakpoint
alter table payments drop constraint if exists payments_opening_amount_chk;
--> statement-breakpoint
alter table payments add constraint payments_opening_amount_chk check (opening_amount >= 0 and opening_amount <= amount);
--> statement-breakpoint
-- Backfill: before this column, money paid against an opening balance was left unallocated (shown as an advance).
-- Per contact, move the unallocated part of its payments onto the opening balance still owed — oldest payment first —
-- but never more than the advance really left (unallocated payments less refunds paid out of the advance). A
-- receivable opening is settled by money in, a payable one by money out. Re-running moves nothing more.
with owed as (
  select c.id as contact_id, case when c.opening_balance_type = 'receivable' then 'in' else 'out' end as dir,
         c.opening_balance - coalesce((select sum(p.opening_amount) from payments p
           where p.contact_id = c.id and p.deleted_at is null and not p.is_refund
             and p.direction = case when c.opening_balance_type = 'receivable' then 'in' else 'out' end), 0) as left_owed
  from contacts c
  where c.opening_balance > 0 and c.opening_balance_type in ('receivable', 'payable')
), pool as (
  select o.contact_id, o.dir, least(o.left_owed, greatest(0,
      coalesce((select sum(p.amount - p.opening_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0))
        from payments p where p.contact_id = o.contact_id and p.deleted_at is null and not p.is_refund and p.direction = o.dir), 0)
    - coalesce((select sum(p.amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0))
        from payments p where p.contact_id = o.contact_id and p.deleted_at is null and p.is_refund and p.direction <> o.dir), 0))) as take
  from owed o where o.left_owed > 0
), free as (
  select p.id, p.contact_id, p.paid_at, pl.take,
         p.amount - p.opening_amount - coalesce((select sum(a.amount) from payment_allocations a where a.payment_id = p.id), 0) as free
  from payments p join pool pl on pl.contact_id = p.contact_id and p.direction = pl.dir
  where p.deleted_at is null and not p.is_refund and pl.take > 0
), run as (
  select id, take, free, sum(free) over (partition by contact_id order by paid_at, id) as cum from free where free > 0
)
update payments p set opening_amount = p.opening_amount + least(r.free, r.take - (r.cum - r.free))
from run r where p.id = r.id and r.take - (r.cum - r.free) > 0;
