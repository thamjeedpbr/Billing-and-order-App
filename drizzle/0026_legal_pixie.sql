ALTER TABLE "roles" ADD COLUMN "home_screen" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "roles" ADD COLUMN "pos_ui_mode" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "home_screen" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pos_ui_mode" text;--> statement-breakpoint
-- the counter and kitchen roles every business starts with: straight to the POS / the kitchen display
UPDATE "roles" SET "home_screen" = 'pos' WHERE "name" = 'Cashier' AND NOT "is_system";--> statement-breakpoint
UPDATE "roles" SET "home_screen" = 'kds' WHERE "name" = 'Cutter' AND NOT "is_system";
