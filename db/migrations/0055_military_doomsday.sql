CREATE TABLE "direct_call_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chat_id" uuid NOT NULL,
	"caller_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	"signal_id" bigint NOT NULL,
	"with_video" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	"declined_at" timestamp with time zone,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "direct_call_history" ADD CONSTRAINT "direct_call_history_chat_id_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_call_history" ADD CONSTRAINT "direct_call_history_caller_id_users_id_fk" FOREIGN KEY ("caller_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "direct_call_history" ADD CONSTRAINT "direct_call_history_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "direct_call_history_signal_idx" ON "direct_call_history" USING btree ("signal_id");--> statement-breakpoint
CREATE INDEX "direct_call_history_chat_idx" ON "direct_call_history" USING btree ("chat_id","started_at");--> statement-breakpoint
CREATE INDEX "direct_call_history_recipient_idx" ON "direct_call_history" USING btree ("recipient_id","started_at");