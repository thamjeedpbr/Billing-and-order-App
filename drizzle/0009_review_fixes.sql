-- Review fixes (hand-written, like 0005–0008).
-- nextNumber()'s first-use insert relied on `on conflict do nothing` with no unique index to conflict on: two first
-- sales of a new series could create two sequence rows and hand out the same number.
-- If this fails with "could not create unique index", the table already holds duplicate series: keep the row with the
-- highest next_number per (business_id, location_id, doc_type, name), delete the others, then re-run.
CREATE UNIQUE INDEX IF NOT EXISTS "number_sequences_series_uq" ON "number_sequences" USING btree ("business_id", coalesce("location_id", 0), "doc_type", "name");--> statement-breakpoint
-- A print job handed to an agent that never acknowledged it (agent crashed) is re-issued after a timeout.
ALTER TABLE "print_jobs" ADD COLUMN IF NOT EXISTS "claimed_at" timestamp with time zone;
