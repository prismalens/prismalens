-- CreateTable
CREATE TABLE "thread_groups" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "icon" TEXT,
    "position" REAL NOT NULL,
    "parentGroupId" TEXT,
    "placeActionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "thread_groups_parentGroupId_fkey" FOREIGN KEY ("parentGroupId") REFERENCES "thread_groups" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- AlterTable: added columns, not Prisma's table rebuild, which would cascade into everything a thread holds.
ALTER TABLE "threads" ADD COLUMN "groupId" TEXT REFERENCES "thread_groups" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "threads" ADD COLUMN "listPosition" REAL;
ALTER TABLE "threads" ADD COLUMN "pinPosition" REAL;
ALTER TABLE "threads" ADD COLUMN "placeActionId" TEXT;
ALTER TABLE "threads" ADD COLUMN "settleActionId" TEXT;

-- CreateIndex
CREATE INDEX "thread_groups_parentGroupId_position_idx" ON "thread_groups"("parentGroupId", "position");

-- CreateIndex
CREATE INDEX "threads_groupId_listPosition_idx" ON "threads"("groupId", "listPosition");

-- CreateIndex
CREATE INDEX "threads_pinPosition_idx" ON "threads"("pinPosition");
