CREATE TABLE "ai_write_claims" (
	"connection_id" bigint NOT NULL,
	"input_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_write_claims_connection_id_input_hash_pk" PRIMARY KEY("connection_id","input_hash")
);
--> statement-breakpoint
ALTER TABLE "ai_write_claims" ADD CONSTRAINT "ai_write_claims_connection_id_ai_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ai_connections"("id") ON DELETE cascade ON UPDATE no action;