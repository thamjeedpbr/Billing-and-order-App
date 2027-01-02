ALTER TABLE "tables_" ADD COLUMN "price_group_id" bigint;--> statement-breakpoint
ALTER TABLE "tables_" ADD COLUMN "agent_id" bigint;--> statement-breakpoint
ALTER TABLE "tables_" ADD CONSTRAINT "tables__price_group_id_price_groups_id_fk" FOREIGN KEY ("price_group_id") REFERENCES "public"."price_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tables_" ADD CONSTRAINT "tables__agent_id_users_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_agent_idx" ON "documents" USING btree ("business_id","commission_agent_id","doc_date") WHERE commission_agent_id is not null;