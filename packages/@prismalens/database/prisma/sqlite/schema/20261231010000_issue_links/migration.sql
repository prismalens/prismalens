-- CreateTable
CREATE TABLE "issue_links" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "repositoryId" TEXT,
    "host" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT,
    "state" TEXT NOT NULL DEFAULT 'unknown',
    "stateReason" TEXT,
    "problem" TEXT,
    "source" TEXT NOT NULL,
    "etag" TEXT,
    "fetchedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "issue_links_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "issue_links_threadId_url_key" ON "issue_links"("threadId", "url");
