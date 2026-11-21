CREATE TABLE "ecom_banners" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ecom_banners_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"image_key" text NOT NULL,
	"title" text,
	"subtitle" text,
	"link_type" text DEFAULT 'none' NOT NULL,
	"link_ref" text,
	"starts_on" date,
	"ends_on" date,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ecom_category_listings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ecom_category_listings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"category_id" bigint NOT NULL,
	"is_visible" boolean DEFAULT true NOT NULL,
	"image_key" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ecom_product_listings" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ecom_product_listings_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"is_visible" boolean DEFAULT true NOT NULL,
	"title" text,
	"description" text,
	"image_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"offer_kind" text,
	"offer_value" numeric(18, 4),
	"offer_from" date,
	"offer_to" date,
	"is_featured" boolean DEFAULT false NOT NULL,
	"max_qty" numeric(18, 4),
	"always_available" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "store_api_errors" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_api_errors_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"key_id" bigint,
	"business_id" bigint,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"status" integer NOT NULL,
	"code" text NOT NULL,
	"origin" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "store_api_keys" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "store_api_keys_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"channel" text NOT NULL,
	"mode" text NOT NULL,
	"key_prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"allowed_origins" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" bigint,
	"last_used_at" timestamp with time zone,
	"calls_count" integer DEFAULT 0 NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ecom_banners" ADD CONSTRAINT "ecom_banners_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecom_category_listings" ADD CONSTRAINT "ecom_category_listings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecom_category_listings" ADD CONSTRAINT "ecom_category_listings_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecom_product_listings" ADD CONSTRAINT "ecom_product_listings_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ecom_product_listings" ADD CONSTRAINT "ecom_product_listings_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_api_errors" ADD CONSTRAINT "store_api_errors_key_id_store_api_keys_id_fk" FOREIGN KEY ("key_id") REFERENCES "public"."store_api_keys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_api_keys" ADD CONSTRAINT "store_api_keys_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ecom_banners_business_idx" ON "ecom_banners" USING btree ("business_id","is_active");--> statement-breakpoint
CREATE UNIQUE INDEX "ecom_category_listings_uq" ON "ecom_category_listings" USING btree ("business_id","category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ecom_product_listings_uq" ON "ecom_product_listings" USING btree ("business_id","product_id");--> statement-breakpoint
CREATE INDEX "ecom_product_listings_visible_idx" ON "ecom_product_listings" USING btree ("business_id","is_visible");--> statement-breakpoint
CREATE INDEX "store_api_errors_key_idx" ON "store_api_errors" USING btree ("key_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "store_api_keys_hash_uq" ON "store_api_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "store_api_keys_public_uq" ON "store_api_keys" USING btree ("public_id");--> statement-breakpoint
CREATE INDEX "store_api_keys_business_idx" ON "store_api_keys" USING btree ("business_id");