import type { TransactionSql } from "postgres";

/**
 * Derived numbers are never taken from another node — each database rebuilds them from the synced facts (docs/18
 * §B3c): stock on hand = Σ stock movements (the ledger, docs/03 §6), a bill's paid total = Σ its allocations + return
 * credit (same rule as refreshPaid in services/documents.ts — keep the two in step); what is left in a batch (FIFO
 * layer) = what came in − Σ what its allocations took and didn't hand back (services/stock.ts keeps the same rule). A
 * batch sold from on two nodes at once would otherwise keep only the last node's figure.
 */
export async function rebuildDerived(tx: TransactionSql, bid: number, pairs: Array<[string, string]>, docs: string[], layers: string[] = []) {
  if (layers.length) {
    await tx`
      with t as (select l.id, greatest(l.qty_in - coalesce((select sum(a.quantity - a.qty_returned) from stock_layer_allocations a where a.layer_id = l.id), 0), 0) as rem
                 from stock_layers l where l.id = any(${layers}::bigint[]) and l.business_id = ${bid})
      update stock_layers l set qty_remaining = t.rem from t where l.id = t.id and l.qty_remaining <> t.rem`;
  }
  if (pairs.length) {
    const v = pairs.map((p) => p[0]), l = pairs.map((p) => p[1]);
    await tx`
      with k as (select distinct * from unnest(${v}::bigint[], ${l}::bigint[]) as k(variation_id, location_id)),
      a as (select m.variation_id, m.location_id, min(m.product_id) as product_id, sum(m.quantity) as q
            from stock_movements m join k using (variation_id, location_id) where m.business_id = ${bid} group by 1, 2)
      insert into stock_levels (variation_id, location_id, product_id, qty_on_hand, updated_at)
      select variation_id, location_id, product_id, q, now() from a
      on conflict (variation_id, location_id) do update set qty_on_hand = excluded.qty_on_hand, updated_at = now()
      where stock_levels.qty_on_hand <> excluded.qty_on_hand`;
  }
  if (docs.length) {
    await tx`
      with p as (
        select d.id,
          -- a cancelled document (or an edit's revision record) keeps its payments and their refunds allocated
          -- (payment-reverse.ts): it reads as unpaid
          case when d.status in ('cancelled', 'superseded') then 0 else coalesce((select sum(amount) from payment_allocations where document_id = d.id), 0) end
          + case when d.type in ('sale_return', 'purchase_return') then coalesce((d.meta->>'creditApplied')::numeric, 0)
                 else coalesce((select sum((r.meta->>'creditApplied')::numeric) from documents r where r.parent_id = d.id and r.type in ('sale_return', 'purchase_return') and r.status = 'final'), 0) end
          -- an expense put on a contact's account (expense-credit.ts) is settled by its journal, not by money
          + case when d.type = 'expense' and d.status <> 'cancelled' then coalesce((d.meta->>'onAccount')::numeric, 0) else 0 end as paid
        from documents d where d.id = any(${docs}::bigint[]) and d.business_id = ${bid})
      update documents d set paid_total = p.paid,
        payment_status = case when p.paid >= d.grand_total - 0.005 then 'paid' when p.paid > 0 then 'partial' else 'due' end
      from p where d.id = p.id and (d.paid_total <> p.paid or d.payment_status is distinct from case when p.paid >= d.grand_total - 0.005 then 'paid' when p.paid > 0 then 'partial' else 'due' end)`;
  }
}
