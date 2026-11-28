ALTER TABLE "locations" ADD COLUMN "zatca_address" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "zatca_units" ADD COLUMN "location_id" bigint;--> statement-breakpoint
ALTER TABLE "zatca_units" ADD CONSTRAINT "zatca_units_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "zatca_units_location_idx" ON "zatca_units" USING btree ("location_id","status");