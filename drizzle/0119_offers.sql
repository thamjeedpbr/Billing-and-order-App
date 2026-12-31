CREATE TABLE "offer_sends" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "offer_sends_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"campaign_id" bigint NOT NULL,
	"guest_device_id" bigint,
	"key" text NOT NULL,
	"result" text,
	"opened_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_campaigns" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "push_campaigns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"image_key" text,
	"audience" jsonb NOT NULL,
	"send_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"held" integer DEFAULT 0 NOT NULL,
	"opened" integer DEFAULT 0 NOT NULL,
	"finished_at" timestamp with time zone,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "push_campaigns_status" CHECK ("push_campaigns"."status" in ('waiting', 'sending', 'sent', 'cancelled', 'missed'))
);
--> statement-breakpoint
ALTER TABLE "guest_devices" ADD COLUMN "offers_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guest_devices" ADD COLUMN "offers_text" text;--> statement-breakpoint
ALTER TABLE "guest_devices" ADD COLUMN "offers_stopped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "guest_devices" ADD COLUMN "last_offer_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "offer_sends" ADD CONSTRAINT "offer_sends_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_sends" ADD CONSTRAINT "offer_sends_campaign_id_push_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."push_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_sends" ADD CONSTRAINT "offer_sends_guest_device_id_guest_devices_id_fk" FOREIGN KEY ("guest_device_id") REFERENCES "public"."guest_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_campaigns" ADD CONSTRAINT "push_campaigns_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_campaigns" ADD CONSTRAINT "push_campaigns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "offer_sends_uq" ON "offer_sends" USING btree ("campaign_id","guest_device_id");--> statement-breakpoint
CREATE UNIQUE INDEX "offer_sends_key_uq" ON "offer_sends" USING btree ("key");--> statement-breakpoint
CREATE INDEX "offer_sends_guest_idx" ON "offer_sends" USING btree ("guest_device_id");--> statement-breakpoint
CREATE INDEX "offer_sends_old_idx" ON "offer_sends" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "push_campaigns_recent_idx" ON "push_campaigns" USING btree ("business_id","send_at");