CREATE TABLE "database_sizes" (
	"business_id" bigint PRIMARY KEY NOT NULL,
	"main_bytes" bigint,
	"main_estimated" boolean DEFAULT false NOT NULL,
	"log_bytes" bigint,
	"limit_mb" integer,
	"log_limit_mb" integer,
	"checked_at" timestamp with time zone,
	"last_trim" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "log_databases" ADD COLUMN "size_bytes" bigint;--> statement-breakpoint
ALTER TABLE "log_databases" ADD COLUMN "size_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "log_databases" ADD COLUMN "full" boolean DEFAULT false NOT NULL;