-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_cron_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT,
    "name" TEXT NOT NULL,
    "schedule" TEXT NOT NULL,
    "recurrence" TEXT,
    "missedPolicy" TEXT NOT NULL DEFAULT 'run_once',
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
    CONSTRAINT "cron_jobs_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_cron_jobs" ("createdAt", "createdBy", "expiresAt", "id", "lastFiredAt", "missedPolicy", "name", "nextAt", "pausedAt", "pendingSince", "prompt", "recurrence", "recurring", "schedule", "skipIfBusy", "skipped", "stoppedAt", "threadId") SELECT "createdAt", "createdBy", "expiresAt", "id", "lastFiredAt", "missedPolicy", "name", "nextAt", "pausedAt", "pendingSince", "prompt", "recurrence", "recurring", "schedule", "skipIfBusy", "skipped", "stoppedAt", "threadId" FROM "cron_jobs";
DROP TABLE "cron_jobs";
ALTER TABLE "new_cron_jobs" RENAME TO "cron_jobs";
CREATE INDEX "cron_jobs_threadId_idx" ON "cron_jobs"("threadId");
CREATE INDEX "cron_jobs_nextAt_idx" ON "cron_jobs"("nextAt");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
