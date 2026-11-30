ALTER TABLE "investors" ADD COLUMN "public_token" text;--> statement-breakpoint
CREATE UNIQUE INDEX "investors_token_uq" ON "investors" USING btree ("public_token");--> statement-breakpoint
-- modules/investments.md §Permissions: investments are Admin-only by default. Before the module's first release, take
-- the investment keys off every role but the system Admin role (an owner then grants them part by part).
DELETE FROM "role_permissions" WHERE "permission_key" LIKE 'investments.%' AND "role_id" IN (SELECT "id" FROM "roles" WHERE NOT "is_system");
