-- Drop what nothing reads since every thread runs the same way, and rename stored words to the ones the code uses.
ALTER TABLE "threads" DROP COLUMN "rootCause";
ALTER TABLE "threads" DROP COLUMN "rootCauseCategory";
ALTER TABLE "threads" DROP COLUMN "kind";
ALTER TABLE "schedules" DROP COLUMN "kind";
ALTER TABLE "schedules" DROP COLUMN "runbook";
ALTER TABLE "schedules" DROP COLUMN "whenAsks";
DELETE FROM "push_outbox" WHERE "kind" = 'finding_ready';

UPDATE "threads" SET "liveTurn" = 'answer' WHERE "liveTurn" = 'report';
-- Every other stored type was PrismaLens starting the thread, not a person.
UPDATE "threads" SET "triggerType" = 'scheduled' WHERE "triggerType" NOT IN ('manual', 'scheduled');
UPDATE "threads" SET "error" = 'Thread' || substr("error", 14) WHERE "error" LIKE 'investigation cancelled%';

-- A key and value here are structural: the same words inside a person's or an agent's text are escaped.
UPDATE "thread_events" SET "event" = replace(replace("event", '"message":"investigation cancelled', '"message":"thread cancelled'), '"message":"Investigation cancelled', '"message":"Thread cancelled')
    WHERE "event" LIKE '%"message":"investigation cancelled%' AND CASE WHEN json_valid("event") THEN json_extract("event", '$.kind') END = 'error';
UPDATE "thread_events" SET "event" = replace("event", '"followUp":"continue"', '"followUp":"chat"')
    WHERE "event" LIKE '%"followUp":"continue"%' AND CASE WHEN json_valid("event") THEN json_extract("event", '$.kind') END = 'operator_message';
UPDATE "thread_events" SET "event" = replace("event", '"kind":"report"', '"kind":"transcript"')
    WHERE "event" LIKE '%"kind":"report"%' AND CASE WHEN json_valid("event") THEN json_extract("event", '$.kind') END IN ('operator_message', 'message_queued');
UPDATE "composer_drafts" SET "body" = replace("body", '"kind":"report"', '"kind":"transcript"');
UPDATE "queue_items" SET "extras" = replace("extras", '"kind":"report"', '"kind":"transcript"'), "editDraft" = replace("editDraft", '"kind":"report"', '"kind":"transcript"');
UPDATE "jobs" SET "payload" = replace("payload", '"kind":"report"', '"kind":"transcript"');

UPDATE "device_session" SET "scopes" = replace("scopes", '"investigate:', '"threads:');
UPDATE "pairing_link" SET "scopes" = replace("scopes", '"investigate:', '"threads:');

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_pairing_link" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "scopes" TEXT NOT NULL DEFAULT '["threads:read","threads:operate"]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME
);
INSERT INTO "new_pairing_link" ("createdAt", "expiresAt", "id", "label", "scopes", "tokenHash", "usedAt") SELECT "createdAt", "expiresAt", "id", "label", "scopes", "tokenHash", "usedAt" FROM "pairing_link";
DROP TABLE "pairing_link";
ALTER TABLE "new_pairing_link" RENAME TO "pairing_link";
CREATE UNIQUE INDEX "pairing_link_tokenHash_key" ON "pairing_link"("tokenHash");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
