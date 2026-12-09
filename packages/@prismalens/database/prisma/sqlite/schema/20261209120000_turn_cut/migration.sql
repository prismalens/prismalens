-- The turn an interruption cut and why, so Resume continues that turn once (#1334 L3); additive.
ALTER TABLE "investigations" ADD COLUMN "cutTurnId" TEXT;
ALTER TABLE "investigations" ADD COLUMN "cutCause" TEXT;

-- A run a restart already left interrupted keeps its Resume.
UPDATE "investigations" SET "cutTurnId" = 'legacy-' || "id", "cutCause" = 'restart'
WHERE "status" = 'failed' AND "endReason" = 'interrupted';
