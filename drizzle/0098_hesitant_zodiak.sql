CREATE INDEX "document_lines_product_idx" ON "document_lines" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "documents_list_id_idx" ON "documents" USING btree ("business_id","type","id");--> statement-breakpoint
CREATE INDEX "payments_biz_paid_idx" ON "payments" USING btree ("business_id","paid_at");--> statement-breakpoint
CREATE INDEX "payments_account_idx" ON "payments" USING btree ("account_id","paid_at") WHERE account_id is not null;--> statement-breakpoint
CREATE INDEX "stock_layers_source_doc_idx" ON "stock_layers" USING btree ("source_document_id") WHERE source_document_id is not null;--> statement-breakpoint
CREATE INDEX "stock_layers_source_line_idx" ON "stock_layers" USING btree ("source_line_id") WHERE source_line_id is not null;--> statement-breakpoint
CREATE INDEX "stock_movements_line_idx" ON "stock_movements" USING btree ("document_line_id") WHERE document_line_id is not null;--> statement-breakpoint
CREATE INDEX "stock_movements_biz_idx" ON "stock_movements" USING btree ("business_id","moved_at");