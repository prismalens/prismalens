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
    "nowOrder" INTEGER,
    "nowBy" TEXT,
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
CREATE UNIQUE INDEX "queue_items_cronJobId_occurrence_key" ON "queue_items"("cronJobId", "occurrence");

-- CreateIndex
CREATE INDEX "queue_attempts_itemId_idx" ON "queue_attempts"("itemId");

-- CreateIndex
CREATE INDEX "queue_attempts_jobId_turnEndedAt_idx" ON "queue_attempts"("jobId", "turnEndedAt");
