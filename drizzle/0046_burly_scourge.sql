CREATE TABLE "log_databases" (
	"business_id" bigint PRIMARY KEY NOT NULL,
	"url_sealed" text NOT NULL,
	"host" text,
	"status" text DEFAULT 'provisioning' NOT NULL,
	"schema_version" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"limit_mb" integer,
	"keep_days" integer DEFAULT 90 NOT NULL,
	"export_before_trim" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "log_outbox" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "log_outbox_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"target_business_id" bigint NOT NULL,
	"ref" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" bigint NOT NULL,
	"user_id" bigint,
	"entity" text NOT NULL,
	"entity_id" bigint NOT NULL,
	"action" text NOT NULL,
	"changes" jsonb,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "security_attempts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "security_attempts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"entity" text NOT NULL,
	"entity_id" bigint NOT NULL,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "log_outbox_target_idx" ON "log_outbox" USING btree ("target_business_id","id");--> statement-breakpoint
CREATE INDEX "security_attempts_recent_idx" ON "security_attempts" USING btree ("business_id","entity","entity_id","created_at");