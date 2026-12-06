ALTER TABLE "variations" ALTER COLUMN "profit_percent" SET DATA TYPE numeric(18, 4);--> statement-breakpoint
ALTER TABLE "variations" ALTER COLUMN "profit_percent" SET DEFAULT '0';