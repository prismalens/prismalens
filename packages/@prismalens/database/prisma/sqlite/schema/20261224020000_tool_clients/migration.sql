-- CreateTable
CREATE TABLE "tool_clients" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "claimedName" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "projects" TEXT,
    "signInId" TEXT,
    "allowedAt" DATETIME NOT NULL,
    "lastUsedAt" DATETIME,
    "offAt" DATETIME,
    "offReason" TEXT,
    "removedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "tool_client_records" (
    "address" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "toolClientId" TEXT,
    "signInId" TEXT,
    "payload" TEXT NOT NULL,
    "usedAt" DATETIME,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("address", "kind", "hash"),
    CONSTRAINT "tool_client_records_toolClientId_fkey" FOREIGN KEY ("toolClientId") REFERENCES "tool_clients" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "tool_client_requests" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "toolClientId" TEXT NOT NULL,
    "signInId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "argsHash" TEXT NOT NULL,
    "targetId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'running',
    "result" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "tool_client_requests_toolClientId_fkey" FOREIGN KEY ("toolClientId") REFERENCES "tool_clients" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "tool_client_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "toolClientId" TEXT NOT NULL,
    "at" DATETIME NOT NULL,
    "by" TEXT NOT NULL,
    "what" TEXT NOT NULL,
    "threadId" TEXT,
    "reason" TEXT,
    "count" INTEGER NOT NULL DEFAULT 1,
    "mergeKey" TEXT,
    CONSTRAINT "tool_client_events_toolClientId_fkey" FOREIGN KEY ("toolClientId") REFERENCES "tool_clients" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tool_client_events_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- AlterTable: an added column, not Prisma's rebuild, which would copy every thread and depend on foreign keys being off.
ALTER TABLE "threads" ADD COLUMN "toolClientId" TEXT REFERENCES "tool_clients" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "threads_toolClientId_idx" ON "threads"("toolClientId");

-- CreateIndex
CREATE UNIQUE INDEX "tool_clients_signInId_key" ON "tool_clients"("signInId");

-- CreateIndex
CREATE INDEX "tool_client_records_signInId_idx" ON "tool_client_records"("signInId");

-- CreateIndex
CREATE INDEX "tool_client_records_toolClientId_idx" ON "tool_client_records"("toolClientId");

-- CreateIndex
CREATE INDEX "tool_client_records_expiresAt_idx" ON "tool_client_records"("expiresAt");

-- CreateIndex
CREATE INDEX "tool_client_requests_finishedAt_idx" ON "tool_client_requests"("finishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "tool_client_requests_toolClientId_key_key" ON "tool_client_requests"("toolClientId", "key");

-- CreateIndex
CREATE INDEX "tool_client_events_toolClientId_at_idx" ON "tool_client_events"("toolClientId", "at");

-- CreateIndex
CREATE INDEX "tool_client_events_threadId_idx" ON "tool_client_events"("threadId");

-- CreateIndex
CREATE UNIQUE INDEX "tool_client_events_toolClientId_mergeKey_key" ON "tool_client_events"("toolClientId", "mergeKey");

