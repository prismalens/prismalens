-- CreateTable
CREATE TABLE "project_members" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "repositoryId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "gitDir" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "added" BOOLEAN NOT NULL DEFAULT false,
    "ignored" BOOLEAN NOT NULL DEFAULT false,
    "missingAt" DATETIME,
    "overrides" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "project_members_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable: added columns, not Prisma's table rebuild, which would cascade into schedules and threads.
ALTER TABLE "repositories" ADD COLUMN "overrides" TEXT;
ALTER TABLE "repositories" ADD COLUMN "settingsRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "repositories" ADD COLUMN "missingAt" DATETIME;

-- CreateIndex
CREATE UNIQUE INDEX "project_members_repositoryId_path_key" ON "project_members"("repositoryId", "path");

-- CreateIndex
CREATE UNIQUE INDEX "project_members_repositoryId_destination_key" ON "project_members"("repositoryId", "destination");
