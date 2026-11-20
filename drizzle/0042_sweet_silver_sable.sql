ALTER TABLE "ai_connections" ADD COLUMN "revoked_reason" text;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "blocked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "blocked_reason" text;