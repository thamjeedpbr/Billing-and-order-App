-- payment_methods.default_account_id (schema/master.ts) was added to the live database by hand and never had a migration,
-- so a database built from migrations alone breaks `pnpm db:seed`. Idempotent: a no-op where it already exists.
ALTER TABLE "payment_methods" ADD COLUMN IF NOT EXISTS "default_account_id" bigint;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = 'payment_methods'::regclass AND c.contype = 'f' AND a.attname = 'default_account_id'
  ) THEN
    ALTER TABLE "payment_methods" ADD CONSTRAINT "payment_methods_default_account_id_fkey" FOREIGN KEY ("default_account_id") REFERENCES "payment_accounts"("id");
  END IF;
END $$;
