-- AlterTable: added columns, not Prisma's table rebuild.
ALTER TABLE "threads" ADD COLUMN "fast" BOOLEAN;
ALTER TABLE "schedules" ADD COLUMN "fast" BOOLEAN;
