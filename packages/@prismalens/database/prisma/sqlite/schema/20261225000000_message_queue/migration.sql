-- AlterTable: added columns, not Prisma's table rebuild, which would cascade into every thread's rows.
ALTER TABLE "threads" ADD COLUMN "pausedAt" DATETIME;
ALTER TABLE "threads" ADD COLUMN "pausedBy" TEXT;
ALTER TABLE "threads" ADD COLUMN "pausedCause" TEXT;

-- CreateTable
CREATE TABLE "queue_items" (
    "ordinal" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'message',
    "senderKind" TEXT NOT NULL,
    "senderId" TEXT,
    "senderName" TEXT,
    "text" TEXT NOT NULL,
    "label" TEXT,
    "extras" TEXT,
    "how" TEXT NOT NULL DEFAULT 'after',
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "reason" TEXT,
    "reasonSince" DATETIME,
    "dueAt" DATETIME,
    "requestKey" TEXT,
    "requestHash" TEXT,
    "againOf" TEXT,
    "wakeId" TEXT,
    "threadMessageId" TEXT,
    "cronJobId" TEXT,
    "occurrence" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    CONSTRAINT "queue_items_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "queue_attempts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "turnSeq" INTEGER,
    "handedOverAt" DATETIME NOT NULL,
    "canProveRead" BOOLEAN NOT NULL DEFAULT false,
    "canShowProgress" BOOLEAN NOT NULL DEFAULT false,
    "takenAt" DATETIME,
    "wentOnAt" DATETIME,
    "readAt" DATETIME,
    "commandRunAt" DATETIME,
    "turnEndedAt" DATETIME,
    "endCause" TEXT,
    "settledAt" DATETIME,
    CONSTRAINT "queue_attempts_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "queue_items" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "queue_items_id_key" ON "queue_items"("id");

-- CreateIndex
CREATE UNIQUE INDEX "queue_items_requestKey_key" ON "queue_items"("requestKey");

-- CreateIndex
CREATE INDEX "queue_items_threadId_state_ordinal_idx" ON "queue_items"("threadId", "state", "ordinal");

-- CreateIndex
CREATE INDEX "queue_items_state_dueAt_idx" ON "queue_items"("state", "dueAt");

-- CreateIndex
CREATE INDEX "queue_items_wakeId_idx" ON "queue_items"("wakeId");

-- CreateIndex
CREATE INDEX "queue_items_threadMessageId_idx" ON "queue_items"("threadMessageId");

-- CreateIndex
CREATE INDEX "queue_items_cronJobId_idx" ON "queue_items"("cronJobId");

-- CreateIndex
CREATE INDEX "queue_attempts_itemId_idx" ON "queue_attempts"("itemId");

-- CreateIndex
CREATE INDEX "queue_attempts_jobId_turnEndedAt_idx" ON "queue_attempts"("jobId", "turnEndedAt");

-- What waits today becomes items, numbered once by time and then id (#1334). First, the threads whose
-- messages only the transcript holds: a live run kept them in memory, a usage limit kept them for its resume.
CREATE TEMP TABLE "queue_wakes" AS
SELECT "id", "threadId", "kind", "reason", "at", CASE WHEN json_valid("payload") THEN "payload" ELSE '{}' END AS "payload"
FROM "thread_wakes"
WHERE "state" = 'pending' AND "kind" IN ('agent', 'pr_watch', 'pr_status', 'cron');

CREATE TEMP TABLE "queue_held" AS
SELECT t."id" AS "threadId", t."status" IN ('pending', 'running') AS "live" FROM "threads" t
WHERE t."status" IN ('pending', 'running') OR EXISTS (
    SELECT 1 FROM "thread_wakes" w
    WHERE w."threadId" = t."id" AND w."kind" = 'limit' AND (
        w."state" = 'pending'
        OR (w."state" = 'skipped'
            AND CASE WHEN json_valid(w."payload")
                THEN json_extract(w."payload", '$.gaveUp') = 1 OR json_extract(w."payload", '$.blocked') = 1 END
            AND NOT EXISTS (
                SELECT 1 FROM "thread_wakes" n
                WHERE n."threadId" = t."id" AND n."kind" = 'limit' AND n."rowid" > w."rowid"
            ))
    )
);

CREATE TEMP TABLE "queue_said" AS
SELECT "threadId", "ordinal", "createdAt", "foldedBy", json_extract("event", '$.kind') AS "kind",
    json_extract("event", '$.messageId') AS "messageId", json_extract("event", '$.delivered') AS "delivered",
    json_extract("event", '$.via.restart') IS NOT NULL AS "restart", "event"
FROM (
    SELECT "threadId", "ordinal", "createdAt", "foldedBy", CASE WHEN json_valid("event") THEN "event" ELSE '{}' END AS "event"
    FROM "thread_events" WHERE "event" LIKE '%"kind":"operator_message"%' OR "event" LIKE '%"kind":"message_%'
)
WHERE "threadId" IN (
    SELECT "threadId" FROM "queue_wakes" UNION SELECT "toId" FROM "thread_messages" WHERE "state" = 'queued'
    UNION SELECT "threadId" FROM "queue_held"
)
  AND json_extract("event", '$.kind') IN ('operator_message', 'message_queued', 'message_edited', 'message_withdrawn');

CREATE INDEX "temp"."queue_said_idx" ON "queue_said"("threadId", "messageId");

CREATE TEMP TABLE "queue_jobs" AS
SELECT "threadId", CASE WHEN json_valid("payload") THEN "payload" ELSE '{}' END AS "payload"
FROM "jobs" WHERE "status" IN ('pending', 'running');

-- What a thread's agent has, and what its unfinished job carries and will send itself: neither goes again.
CREATE TEMP TABLE "queue_given" AS
SELECT "threadId", "messageId" FROM "queue_said"
WHERE "kind" = 'operator_message' AND "delivered" = 1 AND "messageId" IS NOT NULL
UNION
SELECT s."threadId", d.value FROM "queue_said" s, json_each(s."event", '$.delivers') d
WHERE s."kind" = 'operator_message' AND s."delivered" = 1
UNION
SELECT j."threadId", json_extract(j."payload", '$.resume.messageId')
FROM "queue_jobs" j
WHERE json_extract(j."payload", '$.resume.messageId') IS NOT NULL
UNION
SELECT j."threadId", d.value
FROM "queue_jobs" j,
    json_each(j."payload", '$.resume.delivers') d;

CREATE INDEX "temp"."queue_given_idx" ON "queue_given"("threadId", "messageId");

CREATE TEMP TABLE "queue_moved" (
    "id" TEXT, "threadId" TEXT, "senderKind" TEXT, "senderId" TEXT, "senderName" TEXT, "text" TEXT,
    "label" TEXT, "extras" TEXT, "dueAt" DATETIME, "wakeId" TEXT, "threadMessageId" TEXT,
    "cronJobId" TEXT, "occurrence" DATETIME, "at" DATETIME, "part" INTEGER
);

-- A wake several jobs share: one item per job. The first keeps the wake's id, which the transcript names.
INSERT INTO "queue_moved"
SELECT
    CASE WHEN p.key = 0 THEN w."id" ELSE
        lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))
    END,
    w."threadId", 'schedule', json_extract(p.value, '$.origin.id'), json_extract(p.value, '$.origin.name'),
    json_extract(p.value, '$.text'), json_extract(p.value, '$.origin.name'), NULL,
    w."at", w."id", NULL,
    json_extract(w."payload", '$.jobs[' || p.key || '].id'),
    replace(json_extract(w."payload", '$.jobs[' || p.key || '].since'), 'Z', '+00:00'),
    w."at", p.key
FROM "queue_wakes" w, json_each(w."payload", '$.parts') p
WHERE w."kind" = 'cron'
  AND NOT EXISTS (SELECT 1 FROM "queue_given" g WHERE g."threadId" = w."threadId" AND g."messageId" = w."id");

-- Every other message a wake holds; `limit` and `idle_compact` are the app's own work and stay wakes.
INSERT INTO "queue_moved"
SELECT
    w."id", w."threadId",
    CASE w."kind" WHEN 'cron' THEN 'schedule' WHEN 'agent' THEN 'wake' ELSE 'pr' END,
    w."id", NULL, w."reason", json_extract(w."payload", '$.summary'),
    CASE WHEN json_extract(w."payload", '$.resume') = 0 THEN '{"waitForRun":true}' END,
    w."at", w."id", NULL,
    json_extract(w."payload", '$.jobs[0].id'), replace(json_extract(w."payload", '$.jobs[0].since'), 'Z', '+00:00'),
    w."at", 0
FROM "queue_wakes" w
WHERE NOT EXISTS (SELECT 1 FROM "queue_moved" m WHERE m."wakeId" = w."id")
  AND NOT EXISTS (SELECT 1 FROM "queue_given" g WHERE g."threadId" = w."threadId" AND g."messageId" = w."id");

INSERT INTO "queue_moved"
SELECT
    m."id", m."toId", CASE m."type" WHEN 'notice' THEN 'system' ELSE 'thread' END,
    m."fromId", f."title", m."text", NULL, NULL, NULL, NULL, m."id", NULL, NULL, m."createdAt", 0
FROM "thread_messages" m LEFT JOIN "threads" f ON f."id" = m."fromId"
WHERE m."state" = 'queued'
  AND NOT EXISTS (SELECT 1 FROM "queue_given" g WHERE g."threadId" = m."toId" AND g."messageId" = m."id");

-- A line a run ended without reading is recorded undelivered; only a usage limit still holds it.
CREATE TEMP TABLE "queue_lines" AS
SELECT s."messageId", s."threadId", s."event", s."createdAt", MIN(s."ordinal") AS "ordinal"
FROM "queue_said" s JOIN "queue_held" h ON h."threadId" = s."threadId"
WHERE s."foldedBy" IS NULL AND s."messageId" IS NOT NULL
  AND (s."kind" = 'message_queued' OR (s."kind" = 'operator_message' AND NOT h."live" AND s."delivered" = 0 AND NOT s."restart"))
  AND NOT EXISTS (SELECT 1 FROM "queue_given" g WHERE g."threadId" = s."threadId" AND g."messageId" = s."messageId")
  AND NOT EXISTS (
      SELECT 1 FROM "queue_said" d
      WHERE d."threadId" = s."threadId" AND d."foldedBy" IS NULL AND d."messageId" = s."messageId"
        AND (d."kind" = 'message_withdrawn' OR (h."live" AND d."kind" = 'operator_message'))
  )
GROUP BY s."threadId", s."messageId";

-- A line that holds other messages goes whole, in place of each of them.
CREATE TEMP TABLE "queue_inside" AS
SELECT l."threadId", d.value AS "messageId" FROM "queue_lines" l, json_each(l."event", '$.delivers') d
WHERE d.value <> l."messageId";

DELETE FROM "queue_lines" WHERE EXISTS (
    SELECT 1 FROM "queue_inside" i WHERE i."threadId" = "queue_lines"."threadId" AND i."messageId" = "queue_lines"."messageId"
);
DELETE FROM "queue_moved" WHERE EXISTS (
    SELECT 1 FROM "queue_inside" i WHERE i."threadId" = "queue_moved"."threadId"
      AND i."messageId" IN ("queue_moved"."wakeId", "queue_moved"."threadMessageId")
);
INSERT INTO "queue_given" SELECT "threadId", "messageId" FROM "queue_inside";

INSERT INTO "queue_moved"
SELECT
    l."messageId", l."threadId",
    COALESCE(json_extract(l."event", '$.origin.kind'), 'person'),
    json_extract(l."event", '$.origin.id'), json_extract(l."event", '$.origin.name'),
    COALESCE((
        SELECT json_extract(c."event", '$.text') FROM "queue_said" c
        WHERE c."threadId" = l."threadId" AND c."foldedBy" IS NULL AND c."kind" = 'message_edited' AND c."messageId" = l."messageId"
        ORDER BY c."ordinal" DESC LIMIT 1
    ), json_extract(l."event", '$.text')),
    NULL,
    json_object(
        'attachments', json_extract(l."event", '$.attachments'),
        'quotes', json_extract(l."event", '$.quotes'),
        'references', json_extract(l."event", '$.references')
    ),
    NULL, NULL,
    (SELECT m."id" FROM "thread_messages" m WHERE m."id" = l."messageId"),
    NULL, NULL, l."createdAt", 0
FROM "queue_lines" l
WHERE NOT EXISTS (SELECT 1 FROM "queue_moved" m WHERE m."id" = l."messageId");

INSERT INTO "queue_items" (
    "id", "threadId", "senderKind", "senderId", "senderName", "text", "label", "extras", "dueAt",
    "wakeId", "threadMessageId", "cronJobId", "occurrence", "createdAt"
)
SELECT
    "id", "threadId", "senderKind", "senderId", "senderName", "text", "label", "extras", "dueAt",
    "wakeId", "threadMessageId", "cronJobId", "occurrence", "at"
FROM "queue_moved"
ORDER BY
    CASE typeof("at") WHEN 'text' THEN julianday("at") ELSE "at" / 86400000.0 + 2440587.5 END,
    COALESCE("wakeId", "id"), "part";

-- The old rows stay as links; nothing sends from them again.
UPDATE "thread_wakes" SET "state" = 'queued'
WHERE "state" = 'pending' AND "id" IN (SELECT "wakeId" FROM "queue_items" WHERE "wakeId" IS NOT NULL);
UPDATE "thread_messages" SET "state" = 'moved'
WHERE "state" = 'queued' AND "id" IN (SELECT "threadMessageId" FROM "queue_items" WHERE "threadMessageId" IS NOT NULL);
-- What its agent has, or its job or a line above sends, is over as a row of its own.
UPDATE "thread_wakes" SET "state" = 'done', "doneAt" = "at"
WHERE "state" = 'pending' AND EXISTS (SELECT 1 FROM "queue_given" g WHERE g."threadId" = "thread_wakes"."threadId" AND g."messageId" = "thread_wakes"."id")
  AND "id" IN (SELECT "id" FROM "queue_wakes");
UPDATE "thread_messages" SET "state" = 'delivered', "deliveredAt" = COALESCE("deliveredAt", "createdAt")
WHERE "state" = 'queued' AND EXISTS (SELECT 1 FROM "queue_given" g WHERE g."threadId" = "thread_messages"."toId" AND g."messageId" = "thread_messages"."id");

DROP TABLE "queue_inside";
DROP TABLE "queue_lines";
DROP TABLE "queue_moved";
DROP TABLE "queue_given";
DROP TABLE "queue_jobs";
DROP TABLE "queue_said";
DROP TABLE "queue_held";
DROP TABLE "queue_wakes";
