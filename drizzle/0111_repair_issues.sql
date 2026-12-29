CREATE TABLE "repair_charge_defaults" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_charge_defaults_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"charge_type_id" bigint NOT NULL,
	"price_group_id" bigint,
	"amount" numeric(18, 4),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "repair_charge_types" ADD COLUMN "used_for" text[];--> statement-breakpoint
ALTER TABLE "repair_charge_defaults" ADD CONSTRAINT "repair_charge_defaults_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_charge_defaults" ADD CONSTRAINT "repair_charge_defaults_charge_type_id_repair_charge_types_id_fk" FOREIGN KEY ("charge_type_id") REFERENCES "public"."repair_charge_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_charge_defaults" ADD CONSTRAINT "repair_charge_defaults_price_group_id_price_groups_id_fk" FOREIGN KEY ("price_group_id") REFERENCES "public"."price_groups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_charge_defaults_uq" ON "repair_charge_defaults" USING btree ("charge_type_id",coalesce("price_group_id", 0));--> statement-breakpoint
CREATE INDEX "repair_charge_defaults_business_idx" ON "repair_charge_defaults" USING btree ("business_id");