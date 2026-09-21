-- Editing a billed sale (docs/05 "Edits to finalised sales"): the invoice keeps its id and number; the lines it had
-- before the edit move to a `sale_revision` document (status `superseded`, parent_id = the sale) so the stock ledger
-- rows that point at them stay untouched. Reports never read this type. Mirrors drizzle/custom/0002_stock.sql.
-- Safe to re-run.
alter table documents drop constraint if exists documents_type_status_chk;
--> statement-breakpoint
alter table documents add constraint documents_type_status_chk check (
  (type = 'sale'             and status in ('draft','final','cancelled')) or
  (type = 'quotation'        and status in ('draft','final','cancelled')) or
  (type = 'sales_order'      and status in ('draft','confirmed','in_progress','ready','partially_invoiced','invoiced','delivered','served','completed','cancelled')) or
  (type = 'purchase'         and status in ('ordered','pending','partially_received','received','cancelled')) or
  (type = 'production'       and status in ('draft','final','cancelled')) or
  (type = 'stock_transfer'   and status in ('draft','in_transit','partially_received','received','cancelled')) or
  (type = 'stock_adjustment' and status in ('draft','pending_approval','final','cancelled')) or
  (type = 'expense'          and status in ('draft','submitted','approved','rejected','final','cancelled')) or
  (type = 'sale_revision'    and status = 'superseded') or
  (type in ('sale_return','purchase_return','opening_stock','opening_balance','ledger_discount','stock_conversion') and status in ('final','cancelled'))
);
