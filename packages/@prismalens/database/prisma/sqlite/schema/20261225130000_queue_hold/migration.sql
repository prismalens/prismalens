-- AlterTable
ALTER TABLE "threads" ADD COLUMN "pausedPass" TEXT;

-- AlterTable
ALTER TABLE "queue_items" ADD COLUMN "passesHold" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "queue_items" ADD COLUMN "editId" TEXT;
ALTER TABLE "queue_items" ADD COLUMN "editDraft" TEXT;
ALTER TABLE "queue_items" ADD COLUMN "editedAt" DATETIME;
