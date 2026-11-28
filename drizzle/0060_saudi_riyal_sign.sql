-- Saudi riyal: the ﷼ sign (U+FDFC) instead of the letters ر.س, in the country master (src/lib/countries-data.ts —
-- keep the two in step) and for Saudi businesses still on the old default.
UPDATE "countries" SET "currency_symbol" = '﷼' WHERE "id" = 51 AND "currency_code" = 'SAR';--> statement-breakpoint
UPDATE "businesses" SET "currency_symbol" = '﷼' WHERE "currency_code" = 'SAR' AND "currency_symbol" = 'ر.س';
