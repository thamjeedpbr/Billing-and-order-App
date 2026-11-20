CREATE TABLE "ai_connections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ai_connections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"business_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"auth_user_id" uuid NOT NULL,
	"client_id" text,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"access" text NOT NULL,
	"token_prefix" text NOT NULL,
	"access_token_hash" text NOT NULL,
	"access_expires_at" timestamp with time zone,
	"refresh_token_hash" text,
	"prev_refresh_token_hash" text,
	"refresh_rotated_at" timestamp with time zone,
	"refresh_expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"last_used_ip" text,
	"last_user_agent" text,
	"calls_count" integer DEFAULT 0 NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ai_tool_calls" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ai_tool_calls_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"connection_id" bigint NOT NULL,
	"business_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"tool" text NOT NULL,
	"target" text,
	"is_error" boolean DEFAULT false NOT NULL,
	"error" text,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_connections" ADD CONSTRAINT "ai_connections_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_tool_calls" ADD CONSTRAINT "ai_tool_calls_connection_id_ai_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ai_connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_connections_public_uq" ON "ai_connections" USING btree ("public_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_connections_access_uq" ON "ai_connections" USING btree ("access_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_connections_refresh_uq" ON "ai_connections" USING btree ("refresh_token_hash") WHERE refresh_token_hash is not null;--> statement-breakpoint
CREATE INDEX "ai_connections_business_idx" ON "ai_connections" USING btree ("business_id","user_id");--> statement-breakpoint
CREATE INDEX "ai_tool_calls_connection_idx" ON "ai_tool_calls" USING btree ("connection_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_tool_calls_business_idx" ON "ai_tool_calls" USING btree ("business_id","created_at");