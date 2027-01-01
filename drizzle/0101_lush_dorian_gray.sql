CREATE TABLE "offline_moves" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "offline_moves_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"device_id" bigint NOT NULL,
	"state" text NOT NULL,
	"from_kind" text NOT NULL,
	"setups_before" jsonb,
	"closed_at" timestamp with time zone,
	"closed_xid" text,
	"backup_before" text,
	"finished_at" timestamp with time zone,
	"started_by" integer,
	"ended_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sync_closed" (
	"business_id" bigint PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "offline_moves" ADD CONSTRAINT "offline_moves_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offline_moves" ADD CONSTRAINT "offline_moves_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "offline_moves_open_uq" ON "offline_moves" USING btree ("business_id") WHERE state = 'closing';--> statement-breakpoint
CREATE INDEX "offline_moves_business_idx" ON "offline_moves" USING btree ("business_id");