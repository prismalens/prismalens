-- Retire what nothing reads since reports and recommendations left (removal step 9).
-- The case and service tables stay until the code that reads them is gone.
DROP TABLE "recommendations";
DROP TABLE "change_events";
DROP TABLE "incident_similarities";
ALTER TABLE "threads" DROP COLUMN "report";
ALTER TABLE "schedules" DROP COLUMN "report";
