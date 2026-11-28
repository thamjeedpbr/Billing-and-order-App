CREATE TABLE "backup_targets" (
	"business_id" bigint NOT NULL,
	"slot" text NOT NULL,
	"mode" text NOT NULL,
	"preset" text,
	"endpoint" text,
	"region" text,
	"bucket" text,
	"prefix" text,
	"access_key_id" text,
	"secret_sealed" text,
	"path_style" boolean DEFAULT true NOT NULL,
	"passphrase_sealed" text,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "backup_targets_business_id_slot_pk" PRIMARY KEY("business_id","slot")
);
--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "target" text DEFAULT 'primary' NOT NULL;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "target_ref" text;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "encrypted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "sha256" text;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "counts" jsonb;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "check_ok" boolean;--> statement-breakpoint
ALTER TABLE "backup_runs" ADD COLUMN "check_note" text;--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "run_at" text;--> statement-breakpoint
ALTER TABLE "backup_settings" ADD COLUMN "keep_monthly" integer;--> statement-breakpoint
ALTER TABLE "storage_configs" ADD COLUMN "locked_by_admin" boolean DEFAULT false NOT NULL;