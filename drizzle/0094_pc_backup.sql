CREATE TABLE "pc_backup_copies" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pc_backup_copies_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"file_id" bigint NOT NULL,
	"place_id" bigint NOT NULL,
	"status" text NOT NULL,
	"offline" boolean DEFAULT false NOT NULL,
	"key" text,
	"bytes" bigint,
	"encrypted" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_try_at" timestamp with time zone,
	"error" text,
	"started_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pc_backup_files" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pc_backup_files_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"kind" text NOT NULL,
	"made_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pc_backup_places" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pc_backup_places_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"slot" integer NOT NULL,
	"kind" text NOT NULL,
	"preset" text,
	"endpoint" text,
	"region" text,
	"bucket" text,
	"prefix" text,
	"access_key_id" text,
	"secret_sealed" text,
	"path_style" boolean DEFAULT true NOT NULL,
	"folder_path" text,
	"keep_days" integer DEFAULT 30 NOT NULL,
	"keep_monthly" integer DEFAULT 12 NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_try_at" timestamp with time zone,
	"last_error" text,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "pc_backup_settings" (
	"business_id" bigint PRIMARY KEY NOT NULL,
	"run_at" text,
	"run_at_2" text,
	"on_quit" boolean DEFAULT false NOT NULL,
	"passphrase_sealed" text,
	"passphrase_set_at" timestamp with time zone,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "pc_backup_copies" ADD CONSTRAINT "pc_backup_copies_file_id_pc_backup_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."pc_backup_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_backup_copies" ADD CONSTRAINT "pc_backup_copies_place_id_pc_backup_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."pc_backup_places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_backup_files" ADD CONSTRAINT "pc_backup_files_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_backup_places" ADD CONSTRAINT "pc_backup_places_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_backup_settings" ADD CONSTRAINT "pc_backup_settings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pc_backup_copies_place_idx" ON "pc_backup_copies" USING btree ("place_id","status");--> statement-breakpoint
CREATE INDEX "pc_backup_copies_file_idx" ON "pc_backup_copies" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "pc_backup_files_made_idx" ON "pc_backup_files" USING btree ("business_id","made_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pc_backup_places_slot_uq" ON "pc_backup_places" USING btree ("business_id","slot");