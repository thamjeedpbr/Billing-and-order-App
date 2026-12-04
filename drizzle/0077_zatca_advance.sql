ALTER TABLE "payments" ADD COLUMN "advance_doc_id" bigint;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_advance_doc_id_documents_id_fk" FOREIGN KEY ("advance_doc_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payments_advance_doc_idx" ON "payments" USING btree ("advance_doc_id") WHERE advance_doc_id is not null;--> statement-breakpoint
-- docs/36 Phase B2: allow documents.type = 'advance' (advance tax invoice, ZATCA 386); kept in step with drizzle/custom/0002_stock.sql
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
  (type = 'sale_revision'    and status = 'superseded') or -- lines of a billed sale before an edit (drizzle/0012)
  -- 'advance': an advance tax invoice for money taken ahead of a bill (docs/36 Phase B2, ZATCA 386) — not a sale
  (type in ('sale_return','purchase_return','opening_stock','opening_balance','ledger_discount','stock_conversion','advance') and status in ('final','cancelled'))
);
