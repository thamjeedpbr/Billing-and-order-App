ALTER TABLE "zatca_attempts" ADD COLUMN "node" text;--> statement-breakpoint
ALTER TABLE "zatca_attempts" ADD COLUMN "remote_id" bigint;--> statement-breakpoint
ALTER TABLE "zatca_attempts" ADD COLUMN "up_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "zatca_documents" ADD COLUMN "node" text;--> statement-breakpoint
ALTER TABLE "zatca_documents" ADD COLUMN "send_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "zatca_documents" ADD COLUMN "cloud_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "zatca_documents" ADD COLUMN "node_told_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "zatca_documents" ADD COLUMN "up_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "zatca_units" ADD COLUMN "node" text;--> statement-breakpoint
ALTER TABLE "zatca_units" ADD COLUMN "node_name" text;--> statement-breakpoint
ALTER TABLE "zatca_units" ADD COLUMN "remote_id" bigint;--> statement-breakpoint
ALTER TABLE "zatca_versions" ADD COLUMN "up_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "zatca_attempts_remote_uq" ON "zatca_attempts" USING btree ("business_id","node","remote_id") WHERE remote_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "zatca_units_remote_uq" ON "zatca_units" USING btree ("business_id","node","remote_id") WHERE node is not null;