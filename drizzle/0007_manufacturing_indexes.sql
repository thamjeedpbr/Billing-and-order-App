CREATE UNIQUE INDEX IF NOT EXISTS "recipe_outputs_primary_uq" ON "recipe_outputs" ("recipe_id") WHERE "is_primary";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "recipe_outputs_default_uq" ON "recipe_outputs" ("variation_id") WHERE "is_default_for_variation";
