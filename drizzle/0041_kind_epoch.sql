ALTER TABLE "ai_tool_calls" ADD COLUMN "input_hash" text;--> statement-breakpoint
ALTER TABLE "ai_tool_calls" ADD COLUMN "result" text;--> statement-breakpoint
CREATE INDEX "ai_tool_calls_input_idx" ON "ai_tool_calls" USING btree ("connection_id","input_hash") WHERE input_hash is not null;