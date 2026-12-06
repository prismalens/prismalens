-- A person's last send, stamped by the send handler (#1334 L10); additive.
ALTER TABLE "investigations" ADD COLUMN "lastPersonMessageAt" DATETIME;

-- The autonomous-turn ceiling is gone: threads it paused are released.
UPDATE "investigations" SET "autoPause" = NULL WHERE "autoPause" LIKE '%"reason":"ceiling"%';
