-- Editing a received purchase (docs/modules/purchases.md): the lines it had before the edit move to a `purchase_revision`
-- document (status `superseded`, parent_id = the purchase) so the stock ledger rows that point at them stay untouched,
-- like sale_revision (0012). Reports never read this type. Kept in step with drizzle/custom/0002_stock.sql.
alter table documents drop constraint if exists documents_type_status_chk;--> statement-breakpoint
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
