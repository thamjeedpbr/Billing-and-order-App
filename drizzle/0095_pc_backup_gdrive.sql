ALTER TABLE "pc_backup_places" ADD COLUMN "gdrive_account" text;--> statement-breakpoint
ALTER TABLE "pc_backup_places" ADD COLUMN "gdrive_folder_id" text;--> statement-breakpoint
ALTER TABLE "pc_backup_places" ADD COLUMN "gdrive_folder_name" text;--> statement-breakpoint
ALTER TABLE "pc_backup_places" ADD COLUMN "quota_used" bigint;--> statement-breakpoint
ALTER TABLE "pc_backup_places" ADD COLUMN "quota_limit" bigint;--> statement-breakpoint
ALTER TABLE "pc_backup_settings" ADD COLUMN "gdrive_pending" text;