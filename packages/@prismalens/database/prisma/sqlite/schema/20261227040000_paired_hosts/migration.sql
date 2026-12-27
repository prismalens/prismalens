-- CreateTable
CREATE TABLE "paired_hosts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "keyEnc" BLOB NOT NULL,
    "epoch" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "canStartRuns" BOOLEAN NOT NULL,
    "pairedAt" DATETIME NOT NULL,
    "lastSeenAt" DATETIME
);
