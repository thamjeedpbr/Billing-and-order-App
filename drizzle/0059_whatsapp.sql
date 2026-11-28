CREATE TABLE "wa_channels" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wa_channels_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" text NOT NULL,
	"business_id" bigint NOT NULL,
	"provider" text NOT NULL,
	"label" text,
	"display_number" text,
	"verified_name" text,
	"phone_number_id" text,
	"waba_id" text,
	"credentials_sealed" text NOT NULL,
	"webhook_secret_sealed" text,
	"verify_token" text,
	"webhook_endpoint_id" text,
	"status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"last_event_at" timestamp with time zone,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wa_conversations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wa_conversations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"channel_id" bigint NOT NULL,
	"wa_id" text NOT NULL,
	"contact_id" bigint,
	"name" text,
	"last_inbound_at" timestamp with time zone,
	"last_message_at" timestamp with time zone,
	"last_preview" text,
	"unread" integer DEFAULT 0 NOT NULL,
	"needs_reply" boolean DEFAULT false NOT NULL,
	"assigned_user_id" bigint,
	"location_id" bigint,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wa_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wa_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"business_id" bigint NOT NULL,
	"conversation_id" bigint NOT NULL,
	"provider_id" text,
	"wamid" text,
	"direction" text NOT NULL,
	"source" text NOT NULL,
	"type" text NOT NULL,
	"body" text,
	"payload" jsonb,
	"media_ref" text,
	"media_key" text,
	"media_mime" text,
	"media_name" text,
	"status" text,
	"error" text,
	"sent_by_user_id" bigint,
	"document_id" bigint,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wa_conversations" ADD CONSTRAINT "wa_conversations_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_conversations" ADD CONSTRAINT "wa_conversations_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_conversations" ADD CONSTRAINT "wa_conversations_assigned_user_id_users_id_fk" FOREIGN KEY ("assigned_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_messages" ADD CONSTRAINT "wa_messages_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_messages" ADD CONSTRAINT "wa_messages_conversation_id_wa_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."wa_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wa_messages" ADD CONSTRAINT "wa_messages_sent_by_user_id_users_id_fk" FOREIGN KEY ("sent_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wa_channels_public_uq" ON "wa_channels" USING btree ("public_id");--> statement-breakpoint
CREATE INDEX "wa_channels_business_idx" ON "wa_channels" USING btree ("business_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wa_conversations_uq" ON "wa_conversations" USING btree ("business_id","channel_id","wa_id");--> statement-breakpoint
CREATE INDEX "wa_conversations_recent_idx" ON "wa_conversations" USING btree ("business_id","last_message_at");--> statement-breakpoint
CREATE UNIQUE INDEX "wa_messages_wamid_uq" ON "wa_messages" USING btree ("business_id","wamid") WHERE "wa_messages"."wamid" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "wa_messages_provider_uq" ON "wa_messages" USING btree ("business_id","provider_id") WHERE "wa_messages"."provider_id" is not null;--> statement-breakpoint
CREATE INDEX "wa_messages_conv_idx" ON "wa_messages" USING btree ("conversation_id","sent_at");