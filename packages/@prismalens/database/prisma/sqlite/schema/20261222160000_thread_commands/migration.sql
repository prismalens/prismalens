-- CreateTable
CREATE TABLE "thread_commands" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "actionId" TEXT NOT NULL,
    "command" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "cwd" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'running',
    "exitCode" INTEGER,
    "signal" TEXT,
    "output" TEXT,
    "outputBytes" INTEGER,
    "error" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    CONSTRAINT "thread_commands_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "thread_commands_actionId_key" ON "thread_commands"("actionId");

-- CreateIndex
CREATE INDEX "thread_commands_threadId_startedAt_idx" ON "thread_commands"("threadId", "startedAt");

-- CreateIndex
CREATE INDEX "thread_commands_state_idx" ON "thread_commands"("state");
