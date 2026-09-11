-- Secret-chat attachments: the encryption marker.
--
-- A secret chat's text has always travelled as an envelope; its files were
-- refused instead, because bytes uploaded the ordinary way would sit in object
-- storage in the clear. They are now encrypted on the device and uploaded as
-- ciphertext, and these two columns are what the server is allowed to know about
-- that: the nonce the file was sealed with, and how many ciphertext bytes to
-- expect. Both are public by design — the server cannot read the file, and the
-- marker is what lets the send route REFUSE an attachment that was not encrypted.
ALTER TABLE "attachments" ADD COLUMN "enc_iv" text;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "enc_len" integer;