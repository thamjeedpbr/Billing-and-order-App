CREATE TABLE "repair_pushes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_pushes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"event_id" bigint NOT NULL,
	"subscription_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "orders" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD COLUMN "repairs" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_pushes" ADD CONSTRAINT "repair_pushes_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_pushes" ADD CONSTRAINT "repair_pushes_event_id_repair_status_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."repair_status_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_pushes" ADD CONSTRAINT "repair_pushes_subscription_id_push_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."push_subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "repair_pushes_uq" ON "repair_pushes" USING btree ("event_id","subscription_id");--> statement-breakpoint
CREATE INDEX "repair_pushes_sub_idx" ON "repair_pushes" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "repair_pushes_old_idx" ON "repair_pushes" USING btree ("created_at");