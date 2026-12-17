select set_config('app.sync_apply', 'on', true);--> statement-breakpoint
-- Saudi riyal: the official SAMA sign ⃁ (U+20C1) instead of ﷼ (U+FDFC), in the country master
-- (src/lib/countries-data.ts — keep the two in step) and for Saudi businesses still on an old default (﷼ or ر.س).
-- A business that picked "SAR" or anything else keeps it. Our font draws ⃁ in the app and on printed bills; messages
-- and plain-text receipts spell it SAR (docs/06 §19).
UPDATE "countries" SET "currency_symbol" = '⃁' WHERE "id" = 51 AND "currency_code" = 'SAR';--> statement-breakpoint
UPDATE "businesses" SET "currency_symbol" = '⃁' WHERE "currency_code" = 'SAR' AND "currency_symbol" IN ('﷼', 'ر.س');
