-- CreateTable
CREATE TABLE "thread_roots" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "gitDir" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "baseRef" TEXT,
    "settings" TEXT NOT NULL,
    "skipped" TEXT,
    "failure" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "thread_roots_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "schedule_roots" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scheduleId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "gitDir" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "baseRef" TEXT,
    CONSTRAINT "schedule_roots_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "schedules" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable: added columns, not Prisma's table rebuild, which would cascade into schedules and threads.
ALTER TABLE "repositories" ADD COLUMN "lastRoots" TEXT;
ALTER TABLE "threads" ADD COLUMN "workspaceKeptAt" DATETIME;

-- CreateIndex
CREATE UNIQUE INDEX "thread_roots_threadId_position_key" ON "thread_roots"("threadId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "thread_roots_threadId_memberId_key" ON "thread_roots"("threadId", "memberId");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_roots_scheduleId_position_key" ON "schedule_roots"("scheduleId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_roots_scheduleId_memberId_key" ON "schedule_roots"("scheduleId", "memberId");
