-- CreateTable
CREATE TABLE "tool_clients" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "setup" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "projects" TEXT,
    "maxRunning" INTEGER NOT NULL DEFAULT 4,
    "expiresAt" DATETIME,
    "origins" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" DATETIME,
    "revokedAt" DATETIME
);

-- CreateTable
CREATE TABLE "tool_client_requests" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "toolClientId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "argsHash" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "targetId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'running',
    "result" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "tool_client_requests_toolClientId_fkey" FOREIGN KEY ("toolClientId") REFERENCES "tool_clients" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable: an added column, not Prisma's table rebuild, which would cascade into everything a thread holds.
ALTER TABLE "threads" ADD COLUMN "toolClientId" TEXT REFERENCES "tool_clients" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "threads_toolClientId_idx" ON "threads"("toolClientId");

-- CreateIndex
CREATE UNIQUE INDEX "tool_clients_tokenHash_key" ON "tool_clients"("tokenHash");

-- CreateIndex
CREATE INDEX "tool_client_requests_finishedAt_idx" ON "tool_client_requests"("finishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "tool_client_requests_toolClientId_key_key" ON "tool_client_requests"("toolClientId", "key");
