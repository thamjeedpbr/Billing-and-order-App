CREATE TABLE IF NOT EXISTS "recipes" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "business_id" bigint NOT NULL REFERENCES "businesses"("id"),
  "name" text NOT NULL,
  "cost_allocation" text NOT NULL DEFAULT 'manual_percent',
  "production_cost_type" text NOT NULL DEFAULT 'fixed',
  "production_cost" numeric(18, 4) NOT NULL DEFAULT '0',
  "ingredients_cost" numeric(18, 4) NOT NULL DEFAULT '0',
  "batch_cost" numeric(18, 4) NOT NULL DEFAULT '0',
  "instructions" text,
  "is_active" boolean NOT NULL DEFAULT true,
  "created_by" bigint REFERENCES "users"("id"),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone,
  "deleted_at" timestamp with time zone
);

CREATE UNIQUE INDEX IF NOT EXISTS "recipes_name_uq" ON "recipes" ("business_id", "name") WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS "recipe_outputs" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "recipe_id" bigint NOT NULL REFERENCES "recipes"("id") ON DELETE CASCADE,
  "product_id" bigint NOT NULL REFERENCES "products"("id"),
  "variation_id" bigint NOT NULL REFERENCES "variations"("id"),
  "quantity" numeric(18, 4) NOT NULL,
  "unit_id" bigint REFERENCES "units"("id"),
  "unit_multiplier" numeric(18, 4) NOT NULL DEFAULT '1',
  "cost_share_percent" numeric(7, 4) NOT NULL DEFAULT '100',
  "is_primary" boolean NOT NULL DEFAULT false,
  "is_default_for_variation" boolean NOT NULL DEFAULT false,
  "sort_order" integer NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS "recipe_outputs_recipe_variation_uq" ON "recipe_outputs" ("recipe_id", "variation_id");
CREATE INDEX IF NOT EXISTS "recipe_outputs_variation_idx" ON "recipe_outputs" ("variation_id");

CREATE TABLE IF NOT EXISTS "recipe_ingredient_groups" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "recipe_id" bigint NOT NULL REFERENCES "recipes"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "description" text,
  "sort_order" integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS "recipe_ingredients" (
  "id" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "recipe_id" bigint NOT NULL REFERENCES "recipes"("id") ON DELETE CASCADE,
  "group_id" bigint REFERENCES "recipe_ingredient_groups"("id") ON DELETE SET NULL,
  "product_id" bigint NOT NULL REFERENCES "products"("id"),
  "variation_id" bigint NOT NULL REFERENCES "variations"("id"),
  "quantity" numeric(18, 4) NOT NULL,
  "unit_id" bigint REFERENCES "units"("id"),
  "unit_multiplier" numeric(18, 4) NOT NULL DEFAULT '1',
  "waste_percent" numeric(7, 4) NOT NULL DEFAULT '0',
  "sort_order" integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS "recipe_ingredients_variation_idx" ON "recipe_ingredients" ("variation_id");
CREATE INDEX IF NOT EXISTS "recipe_ingredients_recipe_idx" ON "recipe_ingredients" ("recipe_id");

ALTER TABLE "document_lines" ADD COLUMN IF NOT EXISTS "is_output" boolean NOT NULL DEFAULT false;
ALTER TABLE "document_lines" ADD COLUMN IF NOT EXISTS "expected_qty" numeric(18, 4);
ALTER TABLE "document_lines" ADD COLUMN IF NOT EXISTS "wasted_qty" numeric(18, 4) NOT NULL DEFAULT '0';
ALTER TABLE "document_lines" ADD COLUMN IF NOT EXISTS "cost_share_percent" numeric(7, 4);
ALTER TABLE "document_lines" ADD COLUMN IF NOT EXISTS "recipe_group_id" bigint;
