-- AlterTable
ALTER TABLE "pr_subscriptions" ADD COLUMN "stoppedAt" DATETIME;

-- AlterTable
ALTER TABLE "thread_wakes" ADD COLUMN "stoppedAt" DATETIME;

-- CreateTable
CREATE TABLE "cron_fires" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "jobName" TEXT NOT NULL,
    "dueAt" DATETIME NOT NULL,
    "lastDueAt" DATETIME NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "outcome" TEXT NOT NULL DEFAULT 'waiting',
    "heldBy" TEXT,
    "wakeId" TEXT,
    "runNow" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cron_fires_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_cron_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "schedule" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "recurring" BOOLEAN NOT NULL DEFAULT true,
    "nextAt" DATETIME,
    "expiresAt" DATETIME,
    "lastFiredAt" DATETIME,
    "pendingSince" DATETIME,
    "createdBy" TEXT NOT NULL DEFAULT 'agent',
    "skipIfBusy" BOOLEAN NOT NULL DEFAULT false,
    "pausedAt" DATETIME,
    "stoppedAt" DATETIME,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cron_jobs_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_cron_jobs" ("createdAt", "expiresAt", "id", "lastFiredAt", "name", "nextAt", "pendingSince", "prompt", "recurring", "schedule", "skipped", "threadId") SELECT "createdAt", "expiresAt", "id", "lastFiredAt", "name", "nextAt", "pendingSince", "prompt", "recurring", "schedule", "skipped", "threadId" FROM "cron_jobs";
DROP TABLE "cron_jobs";
ALTER TABLE "new_cron_jobs" RENAME TO "cron_jobs";
CREATE INDEX "cron_jobs_threadId_idx" ON "cron_jobs"("threadId");
CREATE INDEX "cron_jobs_nextAt_idx" ON "cron_jobs"("nextAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "cron_fires_threadId_outcome_idx" ON "cron_fires"("threadId", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "cron_fires_jobId_dueAt_key" ON "cron_fires"("jobId", "dueAt");

