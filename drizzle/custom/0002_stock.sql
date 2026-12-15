-- Phase 2 extras applied by seed (idempotent): type/status guard + RLS on new tables.
alter table documents drop constraint if exists documents_type_status_chk;
alter table documents add constraint documents_type_status_chk check (
  (type = 'sale'             and status in ('draft','final','cancelled')) or
  (type = 'quotation'        and status in ('draft','final','cancelled')) or
  (type = 'sales_order'      and status in ('draft','confirmed','in_progress','ready','partially_invoiced','invoiced','delivered','served','completed','cancelled')) or
  (type = 'purchase'         and status in ('ordered','pending','partially_received','received','cancelled')) or
  (type = 'production'       and status in ('draft','final','cancelled')) or
  (type = 'stock_transfer'   and status in ('draft','in_transit','partially_received','received','cancelled')) or
  (type = 'stock_adjustment' and status in ('draft','pending_approval','final','cancelled')) or
  (type = 'expense'          and status in ('draft','submitted','approved','rejected','final','cancelled')) or
  (type in ('sale_revision','purchase_revision') and status = 'superseded') or -- lines of a billed sale / received purchase before an edit (drizzle/0012, 0099)
  -- 'advance': an advance tax invoice for money taken ahead of a bill (docs/36 Phase B2, ZATCA 386) — not a sale
  (type in ('sale_return','purchase_return','opening_stock','opening_balance','ledger_discount','stock_conversion','advance') and status in ('final','cancelled'))
);
do $$ declare t text; begin
  foreach t in array array['documents','stock_movements','stock_layers','stock_adjustment_reasons','payments'] loop
    execute format('alter table %I enable row level security', t);
    if t = 'payments' then continue; end if; -- closed table: RLS on, no Data API policy (0003_lockdown.sql §4)
    execute format('drop policy if exists tenant_isolation on %I', t);
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('create policy tenant_isolation on %I for select to authenticated using (business_id = current_business_id())', t); end if;
  end loop;
end $$;
