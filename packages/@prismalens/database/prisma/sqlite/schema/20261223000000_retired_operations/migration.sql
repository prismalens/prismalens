-- Retire services, incidents, alerts and their maps: nothing reads them since the operations workflow left (#1526).
-- A service schedule runs on nothing from here, so the grants it held for its service go (as an edit or resume did),
-- and its revision advances so an ask from a run before the upgrade cannot save one back.
UPDATE "schedules" SET "alwaysAllow" = NULL, "revision" = "revision" + 1 WHERE "serviceId" IS NOT NULL;

-- DropIndex
DROP INDEX "alert_source_alerts_alertId_sourceAlertId_key";

-- DropIndex
DROP INDEX "alert_source_alerts_alertId_resolvedAt_idx";

-- DropIndex
DROP INDEX "alert_source_alerts_sourceAlertId_idx";

-- DropIndex
DROP INDEX "alerts_externalId_idx";

-- DropIndex
DROP INDEX "alerts_dedupKey_idx";

-- DropIndex
DROP INDEX "alerts_fingerprint_idx";

-- DropIndex
DROP INDEX "alerts_triggeredAt_idx";

-- DropIndex
DROP INDEX "alerts_incidentId_idx";

-- DropIndex
DROP INDEX "alerts_serviceId_idx";

-- DropIndex
DROP INDEX "alerts_severity_idx";

-- DropIndex
DROP INDEX "alerts_status_idx";

-- DropIndex
DROP INDEX "events_processed_idx";

-- DropIndex
DROP INDEX "events_receivedAt_idx";

-- DropIndex
DROP INDEX "events_source_sourceEventId_idx";

-- DropIndex
DROP INDEX "events_idempotencyKey_key";

-- DropIndex
DROP INDEX "incidents_mergedIntoId_idx";

-- DropIndex
DROP INDEX "incidents_priorIncidentId_idx";

-- DropIndex
DROP INDEX "incidents_triggeredAt_idx";

-- DropIndex
DROP INDEX "incidents_serviceId_idx";

-- DropIndex
DROP INDEX "incidents_priority_idx";

-- DropIndex
DROP INDEX "incidents_severity_idx";

-- DropIndex
DROP INDEX "incidents_status_idx";

-- DropIndex
DROP INDEX "incidents_number_key";

-- DropIndex
DROP INDEX "service_dependencies_dependentId_dependencyId_key";

-- DropIndex
DROP INDEX "service_integrations_serviceId_connectionId_key";

-- DropIndex
DROP INDEX "service_integrations_connectionId_idx";

-- DropIndex
DROP INDEX "service_integrations_serviceId_idx";

-- DropIndex
DROP INDEX "service_repositories_serviceId_repositoryId_subPath_key";

-- DropIndex
DROP INDEX "services_name_key";

-- DropIndex
DROP INDEX "timeline_entries_occurredAt_idx";

-- DropIndex
DROP INDEX "timeline_entries_incidentId_idx";

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "alert_source_alerts";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "alerts";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "events";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "incidents";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "service_dependencies";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "service_integrations";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "service_repositories";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "services";
PRAGMA foreign_keys=on;

-- DropTable
PRAGMA foreign_keys=off;
DROP TABLE "timeline_entries";
PRAGMA foreign_keys=on;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_attachments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT,
    "draftKey" TEXT,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_attachments" ("createdAt", "draftKey", "id", "mimeType", "name", "sha256", "size", "threadId") SELECT "createdAt", "draftKey", "id", "mimeType", "name", "sha256", "size", "threadId" FROM "attachments";
DROP TABLE "attachments";
ALTER TABLE "new_attachments" RENAME TO "attachments";
CREATE INDEX "attachments_threadId_idx" ON "attachments"("threadId");
CREATE INDEX "attachments_draftKey_idx" ON "attachments"("draftKey");
CREATE TABLE "new_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'thread-run',
    "threadId" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 3,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "runAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedBy" TEXT,
    "claimedAt" DATETIME,
    "heartbeatAt" DATETIME,
    "startBy" DATETIME,
    "finishedAt" DATETIME,
    "lastError" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_jobs" ("attempts", "claimedAt", "claimedBy", "createdAt", "finishedAt", "heartbeatAt", "id", "kind", "lastError", "maxAttempts", "payload", "priority", "runAt", "startBy", "status", "tenantId", "threadId", "updatedAt") SELECT "attempts", "claimedAt", "claimedBy", "createdAt", "finishedAt", "heartbeatAt", "id", "kind", "lastError", "maxAttempts", "payload", "priority", "runAt", "startBy", "status", "tenantId", "threadId", "updatedAt" FROM "jobs";
DROP TABLE "jobs";
ALTER TABLE "new_jobs" RENAME TO "jobs";
CREATE UNIQUE INDEX "jobs_threadId_key" ON "jobs"("threadId");
CREATE INDEX "jobs_status_runAt_priority_idx" ON "jobs"("status", "runAt", "priority");
CREATE INDEX "jobs_status_heartbeatAt_idx" ON "jobs"("status", "heartbeatAt");
CREATE TABLE "new_schedules" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'service_check',
    "repositoryId" TEXT,
    "runbook" TEXT,
    "brief" TEXT NOT NULL,
    "recurrence" TEXT NOT NULL,
    "harness" TEXT NOT NULL,
    "agentInstance" TEXT,
    "model" TEXT,
    "effort" TEXT,
    "accessLevel" TEXT,
    "whenAsks" TEXT NOT NULL DEFAULT 'decide',
    "alwaysAllow" TEXT,
    "missedPolicy" TEXT NOT NULL DEFAULT 'run_once',
    "catchUpMinutes" INTEGER NOT NULL DEFAULT 360,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "pausedReason" TEXT,
    "bindingsHash" TEXT NOT NULL,
    "nextRunAt" DATETIME,
    "lastEvaluatedAt" DATETIME,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "schedules_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_schedules" ("accessLevel", "agentInstance", "alwaysAllow", "bindingsHash", "brief", "catchUpMinutes", "consecutiveFailures", "createdAt", "effort", "enabled", "harness", "id", "kind", "lastEvaluatedAt", "missedPolicy", "model", "name", "nextRunAt", "pausedReason", "recurrence", "repositoryId", "revision", "runbook", "updatedAt", "whenAsks") SELECT "accessLevel", "agentInstance", "alwaysAllow", "bindingsHash", "brief", "catchUpMinutes", "consecutiveFailures", "createdAt", "effort", "enabled", "harness", "id", "kind", "lastEvaluatedAt", "missedPolicy", "model", "name", "nextRunAt", "pausedReason", "recurrence", "repositoryId", "revision", "runbook", "updatedAt", "whenAsks" FROM "schedules";
DROP TABLE "schedules";
ALTER TABLE "new_schedules" RENAME TO "schedules";
CREATE INDEX "schedules_enabled_nextRunAt_idx" ON "schedules"("enabled", "nextRunAt");
CREATE INDEX "schedules_repositoryId_idx" ON "schedules"("repositoryId");
-- The events trigger names threads, so it is dropped across the rebuild and made again as baseline_060 had it.
DROP TRIGGER "thread_events_ordinal";
CREATE TABLE "new_threads" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "repositoryId" TEXT,
    "scheduleId" TEXT,
    "scheduleRevision" INTEGER,
    "configSnapshot" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    "summary" TEXT,
    "rootCause" TEXT,
    "rootCauseCategory" TEXT,
    "overlay" TEXT,
    "error" TEXT,
    "harnessThreadId" TEXT,
    "harness" TEXT,
    "model" TEXT,
    "effort" TEXT,
    "usage" TEXT,
    "stopRequestedAt" DATETIME,
    "acpSessionId" TEXT,
    "agentSessions" TEXT,
    "agentInstance" TEXT,
    "workspace" TEXT,
    "keptWorktrees" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'local',
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "triggerType" TEXT,
    "triggerReason" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'report',
    "agentMode" TEXT,
    "title" TEXT,
    "titleSetBy" TEXT,
    "helperPlace" TEXT,
    "accessLevel" TEXT,
    "liveTurn" TEXT,
    "lastTurnOutcome" TEXT,
    "endReason" TEXT,
    "cutTurnId" TEXT,
    "cutCause" TEXT,
    "cutLogin" TEXT,
    "preRun" TEXT,
    "awaitingApprovalAt" DATETIME,
    "agentCommands" TEXT,
    "lastVisitedAt" DATETIME,
    "settledAt" DATETIME,
    "teardownAt" DATETIME,
    "autoPause" TEXT,
    "unitsReleasedAt" DATETIME,
    "endedNote" TEXT,
    "pinnedAt" DATETIME,
    "archivedAt" DATETIME,
    "lastActivityAt" DATETIME,
    "eventOrdinal" INTEGER NOT NULL DEFAULT 0,
    "eventGeneration" INTEGER NOT NULL DEFAULT 0,
    "eventsLost" INTEGER NOT NULL DEFAULT 0,
    "limitResetsAt" DATETIME,
    "autoResume" BOOLEAN,
    "autoSettle" TEXT NOT NULL DEFAULT 'default',
    "lastPersonMessageAt" DATETIME,
    "agentPlan" TEXT,
    "parentId" TEXT,
    "rootId" TEXT,
    "role" TEXT,
    "depth" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "threads_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "threads_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "threads" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_threads" ("accessLevel", "acpSessionId", "agentCommands", "agentInstance", "agentMode", "agentPlan", "agentSessions", "archivedAt", "autoPause", "autoResume", "autoSettle", "awaitingApprovalAt", "completedAt", "configSnapshot", "createdAt", "cutCause", "cutLogin", "cutTurnId", "depth", "effort", "endReason", "endedNote", "error", "eventGeneration", "eventOrdinal", "eventsLost", "harness", "harnessThreadId", "helperPlace", "id", "keptWorktrees", "kind", "lastActivityAt", "lastPersonMessageAt", "lastTurnOutcome", "lastVisitedAt", "limitResetsAt", "liveTurn", "model", "origin", "overlay", "parentId", "pinnedAt", "preRun", "repositoryId", "role", "rootCause", "rootCauseCategory", "rootId", "scheduleId", "scheduleRevision", "schemaVersion", "settledAt", "startedAt", "status", "stopRequestedAt", "summary", "teardownAt", "tenantId", "title", "titleSetBy", "triggerReason", "triggerType", "unitsReleasedAt", "updatedAt", "usage", "workspace") SELECT "accessLevel", "acpSessionId", "agentCommands", "agentInstance", "agentMode", "agentPlan", "agentSessions", "archivedAt", "autoPause", "autoResume", "autoSettle", "awaitingApprovalAt", "completedAt", "configSnapshot", "createdAt", "cutCause", "cutLogin", "cutTurnId", "depth", "effort", "endReason", "endedNote", "error", "eventGeneration", "eventOrdinal", "eventsLost", "harness", "harnessThreadId", "helperPlace", "id", "keptWorktrees", "kind", "lastActivityAt", "lastPersonMessageAt", "lastTurnOutcome", "lastVisitedAt", "limitResetsAt", "liveTurn", "model", "origin", "overlay", "parentId", "pinnedAt", "preRun", "repositoryId", "role", "rootCause", "rootCauseCategory", "rootId", "scheduleId", "scheduleRevision", "schemaVersion", "settledAt", "startedAt", "status", "stopRequestedAt", "summary", "teardownAt", "tenantId", "title", "titleSetBy", "triggerReason", "triggerType", "unitsReleasedAt", "updatedAt", "usage", "workspace" FROM "threads";
DROP TABLE "threads";
ALTER TABLE "new_threads" RENAME TO "threads";
CREATE UNIQUE INDEX "threads_harnessThreadId_key" ON "threads"("harnessThreadId");
CREATE INDEX "threads_rootId_idx" ON "threads"("rootId");
CREATE INDEX "threads_parentId_idx" ON "threads"("parentId");
CREATE INDEX "threads_scheduleId_createdAt_idx" ON "threads"("scheduleId", "createdAt");
CREATE INDEX "threads_repositoryId_createdAt_idx" ON "threads"("repositoryId", "createdAt");
CREATE INDEX "threads_status_idx" ON "threads"("status");
CREATE TRIGGER "thread_events_ordinal" AFTER INSERT ON "thread_events"
BEGIN
    UPDATE "threads" SET "eventOrdinal" = "eventOrdinal" + 1 WHERE "id" = NEW."threadId";
    UPDATE "thread_events" SET "ordinal" = (
        SELECT "eventOrdinal" FROM "threads" WHERE "id" = NEW."threadId"
    ) WHERE "id" = NEW."id";
END;
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

