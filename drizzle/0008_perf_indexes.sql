-- Hot-path indexes (orders board / POS pending / queue, kitchen roll-ups, paid refresh, register totals).
-- Hand-trimmed: the generated file also re-emitted objects from the hand-written 0005–0007 migrations.
CREATE INDEX IF NOT EXISTS "documents_open_orders_idx" ON "documents" USING btree ("location_id","id") WHERE type in ('sales_order', 'sale') and status <> 'cancelled' and delivery_status is distinct from 'delivered';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_allocations_document_idx" ON "payment_allocations" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_register_idx" ON "payments" USING btree ("cash_register_id") WHERE cash_register_id is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kitchen_ticket_lines_ticket_idx" ON "kitchen_ticket_lines" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kitchen_tickets_document_idx" ON "kitchen_tickets" USING btree ("document_id");
