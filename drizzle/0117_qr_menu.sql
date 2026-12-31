CREATE TABLE "qr_menu_categories" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "qr_menu_categories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"category_id" bigint NOT NULL,
	"is_visible" boolean DEFAULT true NOT NULL,
	"title" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "qr_menu_designs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "qr_menu_designs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"source" text NOT NULL,
	"clean" jsonb NOT NULL,
	"is_live" boolean DEFAULT false NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "qr_menu_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "qr_menu_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"product_id" bigint NOT NULL,
	"is_visible" boolean DEFAULT true NOT NULL,
	"title" text,
	"description" text,
	"image_key" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_popular" boolean DEFAULT false NOT NULL,
	"sold_out_on" date,
	"hidden_variation_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sold_out_variations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "qr_menu_slides" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "qr_menu_slides_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"kind" text DEFAULT 'slide' NOT NULL,
	"image_key" text,
	"title" text,
	"subtitle" text,
	"link_type" text DEFAULT 'none' NOT NULL,
	"link_ref" text,
	"starts_on" date,
	"ends_on" date,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "tables_" ADD COLUMN "kind" text DEFAULT 'table' NOT NULL;--> statement-breakpoint
ALTER TABLE "tables_" ADD COLUMN "qr_token" text;--> statement-breakpoint
ALTER TABLE "tables_" ADD COLUMN "qr_enabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "tables_" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "qr_menu_categories" ADD CONSTRAINT "qr_menu_categories_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_menu_categories" ADD CONSTRAINT "qr_menu_categories_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_menu_designs" ADD CONSTRAINT "qr_menu_designs_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_menu_designs" ADD CONSTRAINT "qr_menu_designs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_menu_items" ADD CONSTRAINT "qr_menu_items_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_menu_items" ADD CONSTRAINT "qr_menu_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qr_menu_slides" ADD CONSTRAINT "qr_menu_slides_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "qr_menu_categories_uq" ON "qr_menu_categories" USING btree ("business_id","category_id");--> statement-breakpoint
CREATE INDEX "qr_menu_designs_business_idx" ON "qr_menu_designs" USING btree ("business_id","is_live");--> statement-breakpoint
CREATE UNIQUE INDEX "qr_menu_items_uq" ON "qr_menu_items" USING btree ("business_id","product_id");--> statement-breakpoint
CREATE INDEX "qr_menu_items_visible_idx" ON "qr_menu_items" USING btree ("business_id","is_visible");--> statement-breakpoint
CREATE INDEX "qr_menu_slides_business_idx" ON "qr_menu_slides" USING btree ("business_id","is_active");--> statement-breakpoint
CREATE UNIQUE INDEX "tables_qr_token_uq" ON "tables_" USING btree ("qr_token") WHERE qr_token is not null;