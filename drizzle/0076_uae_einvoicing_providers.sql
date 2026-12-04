CREATE TABLE "einv_accounts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "einv_accounts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" text NOT NULL,
	"owner" text NOT NULL,
	"business_id" bigint,
	"provider_id" bigint NOT NULL,
	"env" text DEFAULT 'test' NOT NULL,
	"label" text NOT NULL,
	"credentials_sealed" text,
	"settings" jsonb,
	"access_token_sealed" text,
	"token_expires_at" timestamp with time zone,
	"webhook_secret_sealed" text,
	"partner_ref" text,
	"allowance_month" integer,
	"warn_pct" integer DEFAULT 80 NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "einv_assignments" (
	"business_id" bigint PRIMARY KEY NOT NULL,
	"mode" text DEFAULT 'off' NOT NULL,
	"account_id" bigint,
	"previous_account_id" bigint,
	"provider_company_ref" text,
	"keys_by" text DEFAULT 'admin' NOT NULL,
	"locked_by_admin" boolean DEFAULT false NOT NULL,
	"billing" text DEFAULT 'included' NOT NULL,
	"price_per_bill" numeric(18, 4),
	"revenue_group" text,
	"participant_id" text,
	"registration" text DEFAULT 'none' NOT NULL,
	"auto_send" boolean DEFAULT true NOT NULL,
	"receive" boolean DEFAULT false NOT NULL,
	"assigned_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "einv_providers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "einv_providers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"name" text NOT NULL,
	"mof_no" integer,
	"support" text DEFAULT 'unchecked' NOT NULL,
	"adapter" text DEFAULT 'generic' NOT NULL,
	"kind" text,
	"generic_config" jsonb,
	"company_fields" jsonb,
	"docs_url" text,
	"notes" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "einv_usage" (
	"business_id" bigint NOT NULL,
	"month" text NOT NULL,
	"account_id" bigint,
	"sent" integer DEFAULT 0 NOT NULL,
	"received" integer DEFAULT 0 NOT NULL,
	"refused" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "einv_usage_business_id_month_pk" PRIMARY KEY("business_id","month")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "einv_accounts_public_uq" ON "einv_accounts" USING btree ("public_id");--> statement-breakpoint
CREATE INDEX "einv_accounts_business_idx" ON "einv_accounts" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "einv_assignments_account_idx" ON "einv_assignments" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "einv_providers_code_uq" ON "einv_providers" USING btree ("code");