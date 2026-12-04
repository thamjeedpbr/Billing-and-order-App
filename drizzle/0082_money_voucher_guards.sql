ALTER TABLE "document_lines" ADD COLUMN "tax_class" text;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD COLUMN "cancelled_by" bigint;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD COLUMN "reversed_amount" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD COLUMN "client_key" text;--> statement-breakpoint
ALTER TABLE "money_vouchers" ADD CONSTRAINT "money_vouchers_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "money_vouchers_client_key_uq" ON "money_vouchers" USING btree ("business_id","client_key") WHERE client_key is not null;--> statement-breakpoint
-- review M3: a payment can never be allocated beyond what it is (amount less its opening-balance part). Checked at
-- commit (deferred), so a transaction that moves allocations around in steps is judged on where it ends — and an
-- offline sync or a race that would overpay a bill or spend an advance twice fails instead of being stored.
CREATE OR REPLACE FUNCTION check_payment_allocations() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid bigint; over numeric;
BEGIN
  -- IF, not CASE: a CASE resolves both NEW.id and NEW.payment_id, and each table has only one of them
  IF TG_TABLE_NAME = 'payments' THEN pid := NEW.id; ELSE pid := NEW.payment_id; END IF;
  SELECT coalesce(sum(a.amount), 0) - (p.amount - coalesce(p.opening_amount, 0)) INTO over
    FROM payments p LEFT JOIN payment_allocations a ON a.payment_id = p.id
   WHERE p.id = pid AND p.deleted_at IS NULL GROUP BY p.amount, p.opening_amount;
  IF over IS NOT NULL AND over > 0.005 THEN
    RAISE EXCEPTION 'payment % is allocated % more than it holds', pid, round(over, 2) USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS payment_allocations_within_payment ON payment_allocations;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payment_allocations_within_payment AFTER INSERT OR UPDATE ON payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_allocations();--> statement-breakpoint
DROP TRIGGER IF EXISTS payments_cover_allocations ON payments;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payments_cover_allocations AFTER UPDATE OF amount, opening_amount ON payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_allocations();
