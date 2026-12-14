-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_secrets_requested" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fileDelivery" BOOLEAN NOT NULL DEFAULT false,
    "valueEnc" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" DATETIME,
    CONSTRAINT "secrets_requested_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_secrets_requested" ("answeredAt", "createdAt", "id", "name", "requestId", "threadId", "valueEnc") SELECT "answeredAt", "createdAt", "id", "name", "requestId", "threadId", "valueEnc" FROM "secrets_requested";
DROP TABLE "secrets_requested";
ALTER TABLE "new_secrets_requested" RENAME TO "secrets_requested";
CREATE UNIQUE INDEX "secrets_requested_requestId_key" ON "secrets_requested"("requestId");
CREATE INDEX "secrets_requested_threadId_idx" ON "secrets_requested"("threadId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
