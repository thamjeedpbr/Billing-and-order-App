CREATE TABLE "repair_part_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_part_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"job_id" bigint NOT NULL,
	"product_id" bigint,
	"name" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"supplier" text,
	"note" text,
	"status" text DEFAULT 'requested' NOT NULL,
	"requested_by" bigint NOT NULL,
	"ordered_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "repair_part_request_status_chk" CHECK (status in ('requested','ordered','arrived','cancelled')),
	CONSTRAINT "repair_part_request_qty_chk" CHECK (quantity > 0)
);
--> statement-breakpoint
CREATE TABLE "repair_time_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_time_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"job_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"note" text
);
--> statement-breakpoint
CREATE TABLE "feedback" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "feedback_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"location_id" bigint,
	"source" text NOT NULL,
	"source_id" bigint NOT NULL,
	"subject" text NOT NULL,
	"contact_id" bigint,
	"staff_user_id" bigint,
	"token" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"requested_by" bigint,
	"channel" text,
	"rating" integer,
	"aspects" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"comment" text,
	"recommend" boolean,
	"submitted_at" timestamp with time zone,
	"edited_at" timestamp with time zone,
	"edit_until" timestamp with time zone,
	"google_clicked_at" timestamp with time zone,
	"follow_up" text DEFAULT 'none' NOT NULL,
	"follow_up_user_id" bigint,
	"follow_up_due" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "feedback_rating_ck" CHECK ("feedback"."rating" is null or "feedback"."rating" between 1 and 5),
	CONSTRAINT "feedback_source_ck" CHECK ("feedback"."source" in ('repair', 'rental', 'used_device', 'sale')),
	CONSTRAINT "feedback_follow_ck" CHECK ("feedback"."follow_up" in ('none', 'open', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "feedback_follow_ups" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "feedback_follow_ups_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"feedback_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"note" text,
	"next_at" date,
	"user_id" bigint,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "video_evidence" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "video_evidence_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"entity" text NOT NULL,
	"entity_id" bigint NOT NULL,
	"stage" text NOT NULL,
	"title" text NOT NULL,
	"provider" text NOT NULL,
	"channel" text,
	"youtube_id" text,
	"storage_key" text,
	"content_type" text,
	"size_bytes" bigint,
	"duration_sec" integer,
	"status" text DEFAULT 'uploading' NOT NULL,
	"show_customer" boolean DEFAULT false NOT NULL,
	"error" text,
	"recorded_by" bigint,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "video_evidence_entity_ck" CHECK ("video_evidence"."entity" in ('repair_job', 'used_device', 'rental')),
	CONSTRAINT "video_evidence_status_ck" CHECK ("video_evidence"."status" in ('uploading', 'ready', 'failed', 'deleted')),
	CONSTRAINT "video_evidence_provider_ck" CHECK ("video_evidence"."provider" in ('youtube', 'storage'))
);
--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "device_type" text DEFAULT 'phone' NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "missing_items" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "priority" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "commission_agent_id" bigint;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "qc" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD COLUMN "pickup" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "used_device_details" ADD COLUMN "device_type" text DEFAULT 'phone' NOT NULL;--> statement-breakpoint
ALTER TABLE "used_device_details" ADD COLUMN "specs" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "used_device_details" ADD COLUMN "checks" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "repair_part_requests" ADD CONSTRAINT "repair_part_requests_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_part_requests" ADD CONSTRAINT "repair_part_requests_job_id_repair_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."repair_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_part_requests" ADD CONSTRAINT "repair_part_requests_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_part_requests" ADD CONSTRAINT "repair_part_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_time_logs" ADD CONSTRAINT "repair_time_logs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_time_logs" ADD CONSTRAINT "repair_time_logs_job_id_repair_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."repair_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_time_logs" ADD CONSTRAINT "repair_time_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_staff_user_id_users_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_follow_up_user_id_users_id_fk" FOREIGN KEY ("follow_up_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_follow_ups" ADD CONSTRAINT "feedback_follow_ups_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_follow_ups" ADD CONSTRAINT "feedback_follow_ups_feedback_id_feedback_id_fk" FOREIGN KEY ("feedback_id") REFERENCES "public"."feedback"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_follow_ups" ADD CONSTRAINT "feedback_follow_ups_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_evidence" ADD CONSTRAINT "video_evidence_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_evidence" ADD CONSTRAINT "video_evidence_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "repair_part_requests_job_idx" ON "repair_part_requests" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE INDEX "repair_part_requests_open_idx" ON "repair_part_requests" USING btree ("business_id","status");--> statement-breakpoint
CREATE INDEX "repair_time_logs_job_idx" ON "repair_time_logs" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "repair_time_logs_running_uq" ON "repair_time_logs" USING btree ("business_id","user_id") WHERE ended_at is null;--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_token_uq" ON "feedback" USING btree ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "feedback_source_uq" ON "feedback" USING btree ("business_id","source","source_id");--> statement-breakpoint
CREATE INDEX "feedback_list_idx" ON "feedback" USING btree ("business_id","submitted_at");--> statement-breakpoint
CREATE INDEX "feedback_follow_idx" ON "feedback" USING btree ("business_id","follow_up","follow_up_due");--> statement-breakpoint
CREATE INDEX "feedback_follow_ups_idx" ON "feedback_follow_ups" USING btree ("feedback_id","at");--> statement-breakpoint
CREATE INDEX "video_evidence_entity_idx" ON "video_evidence" USING btree ("business_id","entity","entity_id");--> statement-breakpoint
CREATE INDEX "video_evidence_day_idx" ON "video_evidence" USING btree ("business_id","recorded_at");--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_jobs_commission_agent_id_users_id_fk" FOREIGN KEY ("commission_agent_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "used_device_details_type_idx" ON "used_device_details" USING btree ("business_id","device_type");--> statement-breakpoint
ALTER TABLE "repair_jobs" ADD CONSTRAINT "repair_priority_chk" CHECK (priority in ('normal','urgent','express'));--> statement-breakpoint
alter table "repair_part_requests" enable row level security;--> statement-breakpoint
alter table "repair_time_logs" enable row level security;--> statement-breakpoint
alter table "feedback" enable row level security;--> statement-breakpoint
alter table "feedback_follow_ups" enable row level security;--> statement-breakpoint
alter table "video_evidence" enable row level security;
