ALTER TABLE "offline_moves" ADD COLUMN "read_at" jsonb;--> statement-breakpoint
ALTER TABLE "offline_moves" ADD COLUMN "return_device_id" bigint;--> statement-breakpoint
ALTER TABLE "offline_moves" ADD COLUMN "return_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offline_moves" ADD COLUMN "return_from" jsonb;--> statement-breakpoint
ALTER TABLE "offline_moves" ADD COLUMN "returned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offline_moves" ADD COLUMN "returned_by" integer;--> statement-breakpoint
ALTER TABLE "offline_moves" ADD CONSTRAINT "offline_moves_return_device_id_devices_id_fk" FOREIGN KEY ("return_device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;