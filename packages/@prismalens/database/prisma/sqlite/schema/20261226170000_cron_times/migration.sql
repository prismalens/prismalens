-- AlterTable
ALTER TABLE "cron_jobs" ADD COLUMN "missedPolicy" TEXT NOT NULL DEFAULT 'run_once';
ALTER TABLE "cron_jobs" ADD COLUMN "recurrence" TEXT;
