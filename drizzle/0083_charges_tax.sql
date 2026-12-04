ALTER TABLE "documents" ADD COLUMN "charges_tax" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "charges_tax_rate" numeric(18, 4) DEFAULT '0' NOT NULL;