ALTER TABLE "users" ADD COLUMN "signed_out_at" timestamp with time zone;--> statement-breakpoint
-- docs/26: every role may connect an AI assistant to its own login. A one-time grant for the roles businesses already
-- have (new businesses get it from DEFAULT_ROLES); an owner who later unticks it keeps it unticked.
INSERT INTO "permissions" ("key", "module", "action", "label") VALUES ('ai.connect', 'ai', 'connect', 'Connect an AI assistant to my account') ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission_key") SELECT "id", 'ai.connect' FROM "roles" WHERE "deleted_at" IS NULL AND NOT "is_system" ON CONFLICT DO NOTHING;
