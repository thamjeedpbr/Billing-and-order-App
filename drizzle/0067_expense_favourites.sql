ALTER TABLE "expense_categories" ADD COLUMN "is_favourite" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- default buttons on Add expense: salaries & wages, travel, rent, food
UPDATE "expense_categories" SET "is_favourite" = true WHERE "deleted_at" IS NULL AND "is_active" AND (
  "name" ~* '(\msalar|\mwage|\mrent\M|\mtravel|\mtransport|\mfood)');--> statement-breakpoint
INSERT INTO "expense_categories" ("business_id", "name", "is_favourite")
  SELECT b."id", 'Food', true FROM "businesses" b
  WHERE NOT EXISTS (SELECT 1 FROM "expense_categories" c WHERE c."business_id" = b."id" AND c."deleted_at" IS NULL AND c."name" ~* 'food');
