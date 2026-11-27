ALTER TABLE "subscriptions" ADD COLUMN "module_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
-- Lane reports became a module of their own (lib/modules/registry.ts): whoever had lanes keeps the lane report
UPDATE "businesses" SET "enabled_modules" = "enabled_modules" || '{"lane_reports": true}'::jsonb WHERE ("enabled_modules"->>'lanes') = 'true';--> statement-breakpoint
UPDATE "plans" SET "features" = jsonb_set("features", '{modules}', ("features"->'modules') || '["lane_reports"]'::jsonb) WHERE jsonb_typeof("features"->'modules') = 'array' AND ("features"->'modules') @> '["lanes"]'::jsonb AND NOT ("features"->'modules') @> '["lane_reports"]'::jsonb;
