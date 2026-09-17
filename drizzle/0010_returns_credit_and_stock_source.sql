-- Split out of 0009: that file had already been applied when these statements were added, and drizzle never re-runs an applied migration.
-- Credit / debit notes now clear what is still owed on their invoice / bill (documents.meta.creditApplied, counted in
-- paid_total by refreshPaid). Backfill existing returns, oldest first, so a returned-but-unpaid invoice stops showing as due.
DO $$
DECLARE r record; credit numeric; due numeric; applied numeric;
BEGIN
  FOR r IN SELECT d.id, d.parent_id, d.grand_total FROM documents d
           WHERE d.type IN ('sale_return', 'purchase_return') AND d.status = 'final' AND d.parent_id IS NOT NULL AND NOT (d.meta ? 'creditApplied')
           ORDER BY d.id LOOP
    SELECT r.grand_total - coalesce(sum(amount), 0) INTO credit FROM payment_allocations WHERE document_id = r.id;
    SELECT greatest(grand_total - paid_total, 0) INTO due FROM documents WHERE id = r.parent_id AND status <> 'cancelled';
    applied := greatest(least(coalesce(credit, 0), coalesce(due, 0)), 0);
    UPDATE documents SET meta = meta || jsonb_build_object('creditApplied', to_char(applied, 'FM999999999999990.0000')),
                         paid_total = paid_total + applied,
                         payment_status = CASE WHEN paid_total + applied >= grand_total - 0.005 THEN 'paid' WHEN paid_total + applied > 0 THEN 'partial' ELSE 'due' END
      WHERE id = r.id;
    IF applied > 0 THEN
      UPDATE documents SET paid_total = paid_total + applied,
                           payment_status = CASE WHEN paid_total + applied >= grand_total - 0.005 THEN 'paid' ELSE 'partial' END
        WHERE id = r.parent_id;
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
-- docs/15 — cut / prepared items draw their stock from a raw product's batches (factor × quantity sold).
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "stock_from_variation_id" bigint;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "stock_from_factor" numeric(18, 4) DEFAULT '1' NOT NULL;
