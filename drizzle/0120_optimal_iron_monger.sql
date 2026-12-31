CREATE TABLE "repair_warranty_claims" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repair_warranty_claims_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"job_id" bigint NOT NULL,
	"claimed_on" date NOT NULL,
	"problem" text NOT NULL,
	"work_done" text,
	"new_job_id" bigint,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "repair_warranty_claims" ADD CONSTRAINT "repair_warranty_claims_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_warranty_claims" ADD CONSTRAINT "repair_warranty_claims_job_id_repair_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."repair_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_warranty_claims" ADD CONSTRAINT "repair_warranty_claims_new_job_id_repair_jobs_id_fk" FOREIGN KEY ("new_job_id") REFERENCES "public"."repair_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repair_warranty_claims" ADD CONSTRAINT "repair_warranty_claims_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "repair_warranty_claims_job_idx" ON "repair_warranty_claims" USING btree ("business_id","job_id");--> statement-breakpoint
CREATE INDEX "repair_warranty_claims_new_job_idx" ON "repair_warranty_claims" USING btree ("new_job_id") WHERE new_job_id is not null;--> statement-breakpoint
CREATE INDEX "repair_jobs_reopened_idx" ON "repair_jobs" USING btree ("reopened_from_job_id") WHERE reopened_from_job_id is not null;