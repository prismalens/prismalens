-- AlterTable
ALTER TABLE "threads" ADD COLUMN "deleteAt" DATETIME;

-- CreateTable
CREATE TABLE "thread_batches" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "action" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'counted',
    "byThread" TEXT,
    "items" TEXT NOT NULL,
    "at" DATETIME,
    "undoUntil" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "threads_deleteAt_idx" ON "threads"("deleteAt");

-- CreateIndex
CREATE INDEX "thread_batches_createdAt_idx" ON "thread_batches"("createdAt");
