-- Isolated agent instances (#1398); additive. A harness's external login has no row.
CREATE TABLE "agent_instances" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "harness" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE INDEX "agent_instances_harness_idx" ON "agent_instances"("harness");

ALTER TABLE "investigations" ADD COLUMN "agentInstance" TEXT;
ALTER TABLE "schedules" ADD COLUMN "agentInstance" TEXT;
