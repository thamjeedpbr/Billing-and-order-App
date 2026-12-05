CREATE TABLE "hub_devices" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hub_devices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"device_key" text NOT NULL,
	"secret_hash" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"via" text NOT NULL,
	"user_agent" text,
	"app_version" text,
	"ip" text,
	"status" text NOT NULL,
	"off_reason" text,
	"off_at" timestamp with time zone,
	"off_by" text,
	"last_auth_user_id" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "hub_metrics" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "hub_metrics_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"cpu_pct" real NOT NULL,
	"mem_used" bigint NOT NULL,
	"mem_total" bigint NOT NULL,
	"disk_free" bigint,
	"disk_total" bigint,
	"app_rss" bigint NOT NULL,
	"db_bytes" bigint,
	"devices_online" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hub_devices" ADD CONSTRAINT "hub_devices_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hub_metrics" ADD CONSTRAINT "hub_metrics_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hub_devices_key_uq" ON "hub_devices" USING btree ("business_id","device_key");--> statement-breakpoint
CREATE INDEX "hub_devices_seen_idx" ON "hub_devices" USING btree ("business_id","last_seen_at");--> statement-breakpoint
CREATE INDEX "hub_metrics_at_idx" ON "hub_metrics" USING btree ("business_id","at");