CREATE TABLE "login_directory" (
	"auth_user_id" uuid PRIMARY KEY NOT NULL,
	"business_id" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tenant_databases" (
	"business_id" bigint PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"url_sealed" text,
	"direct_url_sealed" text,
	"host" text,
	"status" text DEFAULT 'provisioning' NOT NULL,
	"schema_version" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "subdomain" text;--> statement-breakpoint
ALTER TABLE "login_directory" ADD CONSTRAINT "login_directory_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_databases" ADD CONSTRAINT "tenant_databases_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "login_directory_business_idx" ON "login_directory" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "businesses_subdomain_uq" ON "businesses" USING btree ("subdomain") WHERE subdomain is not null;