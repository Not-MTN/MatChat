-- One secret-chat key per DEVICE, not one per person.
--
-- A person has several devices and each has its own key pair, because a key a
-- phone shares with a laptop is a key a compromised phone can hand over on the
-- laptop's behalf. Until now the primary key was (chat_id, user_id), so a second
-- device publishing its key overwrote the first — which is exactly why a new
-- laptop looked to the other person like an identity change.
--
-- Rows written before this migration keep device_id = '' and read as "the one
-- device this person had", so nothing existing is orphaned and a first device
-- does not have to re-publish to keep working.
--
-- STATEMENT ORDER IS LOAD-BEARING. drizzle-kit emitted the primary-key rebuild
-- BEFORE the ADD COLUMN it depends on, which parses but fails on a real database
-- ("column device_id does not exist"). The columns are added first, then the
-- index, then the constraint is swapped.
ALTER TABLE "secret_chat_keys" ADD COLUMN "device_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "secret_chat_keys" ADD COLUMN "device_label" text;--> statement-breakpoint
CREATE INDEX "secret_chat_keys_chat_idx" ON "secret_chat_keys" USING btree ("chat_id");--> statement-breakpoint
ALTER TABLE "secret_chat_keys" DROP CONSTRAINT "secret_chat_keys_chat_id_user_id_pk";--> statement-breakpoint
ALTER TABLE "secret_chat_keys" ADD CONSTRAINT "secret_chat_keys_chat_id_user_id_device_id_pk" PRIMARY KEY("chat_id","user_id","device_id");
