-- PrismaLens 0.6.0 baseline: the whole schema in one migration (RESET060).
-- CreateTable
CREATE TABLE "services" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "name" TEXT NOT NULL,
    "displayName" TEXT,
    "description" TEXT,
    "type" TEXT NOT NULL DEFAULT 'service',
    "tier" TEXT NOT NULL DEFAULT 'tier_3',
    "team" TEXT,
    "slackChannel" TEXT,
    "tags" TEXT,
    "metadata" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "repositories" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "connectionId" TEXT,
    "sourceKind" TEXT NOT NULL DEFAULT 'url',
    "fullName" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "subPath" TEXT,
    "plain" BOOLEAN NOT NULL DEFAULT false,
    "workIn" TEXT,
    "description" TEXT,
    "language" TEXT,
    "defaultBranch" TEXT NOT NULL DEFAULT 'main',
    "isPrivate" BOOLEAN NOT NULL DEFAULT false,
    "metadata" TEXT,
    "syncBranch" TEXT,
    "syncHead" TEXT,
    "syncError" TEXT,
    "syncedAt" DATETIME,
    "iconKey" TEXT,
    "iconCheckedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "repositories_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "service_repositories" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "serviceId" TEXT NOT NULL,
    "repositoryId" TEXT NOT NULL,
    "subPath" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "service_repositories_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "service_repositories_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "service_dependencies" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "dependentId" TEXT NOT NULL,
    "dependencyId" TEXT NOT NULL,
    "dependencyType" TEXT NOT NULL DEFAULT 'runtime',
    "criticality" TEXT NOT NULL DEFAULT 'required',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "service_dependencies_dependentId_fkey" FOREIGN KEY ("dependentId") REFERENCES "services" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "service_dependencies_dependencyId_fkey" FOREIGN KEY ("dependencyId") REFERENCES "services" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "source" TEXT NOT NULL,
    "sourceEventId" TEXT,
    "idempotencyKey" TEXT,
    "eventType" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "eventTime" DATETIME,
    "processed" BOOLEAN NOT NULL DEFAULT false,
    "alertId" TEXT,
    CONSTRAINT "events_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "alerts" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "alerts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "dedupKey" TEXT NOT NULL,
    "fingerprint" TEXT,
    "externalId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "severity" TEXT NOT NULL DEFAULT 'medium',
    "status" TEXT NOT NULL DEFAULT 'triggered',
    "source" TEXT,
    "sourceUrl" TEXT,
    "serviceId" TEXT,
    "tags" TEXT,
    "labels" TEXT,
    "triggeredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" DATETIME,
    "resolvedAt" DATETIME,
    "occurrenceCount" INTEGER NOT NULL DEFAULT 1,
    "lastOccurrence" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rawPayload" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "incidentId" TEXT,
    CONSTRAINT "alerts_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "alerts_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "incidents" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "incidents" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "severity" TEXT NOT NULL DEFAULT 'medium',
    "status" TEXT NOT NULL DEFAULT 'triggered',
    "priority" TEXT NOT NULL DEFAULT 'p3',
    "serviceId" TEXT,
    "assignedToId" TEXT,
    "correlationReason" TEXT,
    "tags" TEXT,
    "customerImpact" TEXT,
    "actualCause" TEXT,
    "actualCauseCategory" TEXT,
    "affectedSystems" TEXT,
    "triggeredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" DATETIME,
    "resolvedAt" DATETIME,
    "alertCount" INTEGER NOT NULL DEFAULT 0,
    "timeToAcknowledge" INTEGER,
    "timeToResolve" INTEGER,
    "reopenedAt" DATETIME,
    "reopenReason" TEXT,
    "closedAt" DATETIME,
    "timeToClose" INTEGER,
    "priorIncidentId" TEXT,
    "mergedIntoId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "incidents_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "incidents_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "user" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "attachments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "incidentId" TEXT,
    "investigationId" TEXT,
    "draftKey" TEXT,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "attachments_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "incidents" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "threads" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "incidentId" TEXT,
    "serviceId" TEXT,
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
    "report" TEXT,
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
    "origin" TEXT NOT NULL DEFAULT 'local',
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "triggerType" TEXT,
    "triggerReason" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'investigation',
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
    CONSTRAINT "threads_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "incidents" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "threads_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "threads_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "threads_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "threads" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "thread_wakes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "at" DATETIME NOT NULL,
    "reason" TEXT NOT NULL,
    "payload" TEXT,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" DATETIME,
    CONSTRAINT "thread_wakes_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "thread_reads" (
    "investigationId" TEXT NOT NULL PRIMARY KEY,
    "generation" INTEGER NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "readAt" DATETIME NOT NULL,
    CONSTRAINT "thread_reads_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "thread_attention" (
    "investigationId" TEXT NOT NULL PRIMARY KEY,
    "lastStatus" TEXT,
    "turnEndedAt" DATETIME,
    "follow" TEXT,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "thread_attention_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "attention_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT,
    "detail" TEXT,
    "resetsAt" DATETIME,
    "ordinal" INTEGER NOT NULL,
    "generation" INTEGER NOT NULL,
    "notify" BOOLEAN NOT NULL,
    "silenced" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" DATETIME,
    CONSTRAINT "attention_events_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "pull_requests" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "repositoryId" TEXT,
    "host" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT,
    "state" TEXT NOT NULL DEFAULT 'unknown',
    "review" TEXT NOT NULL DEFAULT 'unknown',
    "checks" TEXT,
    "conflicts" BOOLEAN,
    "detail" TEXT,
    "source" TEXT NOT NULL,
    "etag" TEXT,
    "headSha" TEXT,
    "fetchedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "pull_requests_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "checkout_leases" (
    "canonicalPath" TEXT NOT NULL PRIMARY KEY,
    "generation" TEXT NOT NULL,
    "investigationId" TEXT NOT NULL,
    "takenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "checkout_leases_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "thread_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "ordinal" INTEGER NOT NULL DEFAULT 0,
    "branchId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "foldedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "thread_events_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "turn_inputs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "attempt" INTEGER NOT NULL,
    "parts" TEXT NOT NULL,
    "chars" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "turn_inputs_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "recommendations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'medium',
    "category" TEXT,
    "urgency" TEXT,
    "actionable" BOOLEAN NOT NULL DEFAULT true,
    "estimatedEffort" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "implementedAt" DATETIME,
    "implementedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "recommendations_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "timeline_entries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "incidentId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "metadata" TEXT,
    "source" TEXT NOT NULL DEFAULT 'system',
    "userId" TEXT,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "timeline_entries_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "incidents" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "timeline_entries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "change_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "type" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "timestamp" DATETIME NOT NULL,
    "serviceId" TEXT,
    "description" TEXT,
    "metadata" TEXT,
    "dedupeKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "change_events_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "incident_similarities" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "incidentId" TEXT NOT NULL,
    "similarIncidentId" TEXT NOT NULL,
    "similarityScore" INTEGER NOT NULL,
    "matchFactors" TEXT,
    "calculatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "agent_instances" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "harness" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "settings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'string',
    "category" TEXT,
    "description" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "composer_drafts" (
    "scope" TEXT NOT NULL PRIMARY KEY,
    "rev" INTEGER NOT NULL DEFAULT 0,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "body" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "tool_asks" (
    "askId" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "ask" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "outcome" TEXT,
    "answer" TEXT,
    "openedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" DATETIME
);

-- CreateTable
CREATE TABLE "reference_uses" (
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" DATETIME NOT NULL,

    PRIMARY KEY ("kind", "key")
);

-- CreateTable
CREATE TABLE "jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'investigation',
    "investigationId" TEXT NOT NULL,
    "incidentId" TEXT,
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

-- CreateTable
CREATE TABLE "alert_source_alerts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "alertId" TEXT NOT NULL,
    "sourceAlertId" TEXT NOT NULL,
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" DATETIME,
    "lastPulledAt" DATETIME,
    CONSTRAINT "alert_source_alerts_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "alerts" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "schedules" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'service_check',
    "serviceId" TEXT,
    "repositoryId" TEXT,
    "runbook" TEXT,
    "brief" TEXT NOT NULL,
    "recurrence" TEXT NOT NULL,
    "harness" TEXT NOT NULL,
    "agentInstance" TEXT,
    "model" TEXT,
    "effort" TEXT,
    "accessLevel" TEXT,
    "report" BOOLEAN NOT NULL DEFAULT true,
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
    CONSTRAINT "schedules_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "schedules_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "schedule_ticks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scheduleId" TEXT NOT NULL,
    "scheduledFor" DATETIME NOT NULL,
    "decidedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "missedCount" INTEGER NOT NULL DEFAULT 0,
    "missedOverflow" BOOLEAN NOT NULL DEFAULT false,
    "investigationId" TEXT,
    "revision" INTEGER NOT NULL,
    CONSTRAINT "schedule_ticks_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "schedules" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "schedule_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scheduleId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "deviceId" TEXT,
    "before" TEXT,
    "after" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "thread_messages" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "rootId" TEXT NOT NULL,
    "fromId" TEXT NOT NULL,
    "toId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'queue',
    "state" TEXT NOT NULL DEFAULT 'queued',
    "requestId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" DATETIME,
    CONSTRAINT "thread_messages_toId_fkey" FOREIGN KEY ("toId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "message_citations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "sourceThreadId" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "sourceTurn" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "message_citations_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "message_citations_sourceThreadId_fkey" FOREIGN KEY ("sourceThreadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "thread_waits" (
    "waiterId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'any',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("waiterId", "targetId"),
    CONSTRAINT "thread_waits_waiterId_fkey" FOREIGN KEY ("waiterId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "proposals" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "change" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'open',
    "outcome" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" DATETIME,
    CONSTRAINT "proposals_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "pending_actions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "askId" TEXT,
    "callerId" TEXT NOT NULL,
    "rootId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "args" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "result" TEXT,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" DATETIME,
    "executedAt" DATETIME,
    "deliveredAt" DATETIME,
    CONSTRAINT "pending_actions_callerId_fkey" FOREIGN KEY ("callerId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "tree_allowances" (
    "rootId" TEXT NOT NULL PRIMARY KEY,
    "grantedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "grantedBy" TEXT NOT NULL,
    CONSTRAINT "tree_allowances_rootId_fkey" FOREIGN KEY ("rootId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "subagent_sessions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "parentSessionId" TEXT,
    "title" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "canCancel" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    CONSTRAINT "subagent_sessions_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "pr_watches" (
    "prId" TEXT NOT NULL,
    "investigationId" TEXT NOT NULL,
    "until" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,

    PRIMARY KEY ("prId", "investigationId"),
    CONSTRAINT "pr_watches_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "pr_polls" (
    "url" TEXT NOT NULL PRIMARY KEY,
    "headSha" TEXT,
    "etag" TEXT,
    "nextPollAt" DATETIME NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "cursor" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "pr_feed" (
    "prId" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "auto" BOOLEAN NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'watching',
    "reason" TEXT,
    "cursor" TEXT,
    "pending" TEXT,
    "since" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "until" DATETIME,
    "guardFailures" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "pr_feed_prId_fkey" FOREIGN KEY ("prId") REFERENCES "pull_requests" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "pr_feed_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "pr_subscriptions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "prId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "spec" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'active',
    "endReason" TEXT,
    "endNote" TEXT,
    "endAnnounced" BOOLEAN NOT NULL DEFAULT false,
    "guard" TEXT,
    "legacyUntil" TEXT,
    "expiresAt" DATETIME,
    "quietDeliveries" INTEGER NOT NULL DEFAULT 0,
    "filteredCount" INTEGER NOT NULL DEFAULT 0,
    "lastDeliveredAt" DATETIME,
    "since" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "pr_subscriptions_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "pr_subscriptions_prId_fkey" FOREIGN KEY ("prId") REFERENCES "pull_requests" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "pr_deliveries" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "investigationId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "occurredAt" DATETIME NOT NULL,
    "detectedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "wakeId" TEXT,
    "resends" INTEGER NOT NULL DEFAULT 0,
    "retryAt" DATETIME,
    "prevWakeId" TEXT,
    "deliveredAt" DATETIME,
    "parkedAt" DATETIME,
    "discardReason" TEXT
);

-- CreateTable
CREATE TABLE "pr_delivery_members" (
    "deliveryId" INTEGER NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'member',
    "withdrawnBy" TEXT,

    PRIMARY KEY ("deliveryId", "subscriptionId"),
    CONSTRAINT "pr_delivery_members_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "pr_deliveries" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "pr_delivery_members_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "pr_subscriptions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "pr_own_writes" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "writeKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "investigationId" TEXT,
    "by" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "hostId" TEXT,
    "textHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "postedAt" DATETIME
);

-- CreateTable
CREATE TABLE "cron_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "schedule" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "recurring" BOOLEAN NOT NULL DEFAULT true,
    "nextAt" DATETIME,
    "expiresAt" DATETIME,
    "lastFiredAt" DATETIME,
    "pendingSince" DATETIME,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cron_jobs_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "secrets_requested" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "investigationId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "valueEnc" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" DATETIME,
    CONSTRAINT "secrets_requested_investigationId_fkey" FOREIGN KEY ("investigationId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "user" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT,
    "image" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "banned" BOOLEAN,
    "banReason" TEXT,
    "banExpires" DATETIME
);

-- CreateTable
CREATE TABLE "session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "twoFactorVerified" BOOLEAN,
    "activeOrganizationId" TEXT,
    "impersonatedBy" TEXT,
    CONSTRAINT "session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "account" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "accessTokenExpiresAt" DATETIME,
    "refreshTokenExpiresAt" DATETIME,
    "scope" TEXT,
    "idToken" TEXT,
    "password" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "verification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "pairing_link" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "scopes" TEXT NOT NULL DEFAULT '["investigate:read","investigate:operate"]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME
);

-- CreateTable
CREATE TABLE "device_session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tokenHash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scopes" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME,
    "revokedAt" DATETIME,
    "pairingLinkId" TEXT NOT NULL,
    CONSTRAINT "device_session_pairingLinkId_fkey" FOREIGN KEY ("pairingLinkId") REFERENCES "pairing_link" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "push_subscription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "deviceId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastDeliveryAt" DATETIME,
    "lastError" TEXT,
    "expiredAt" DATETIME,
    CONSTRAINT "push_subscription_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "device_session" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "push_outbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "investigationId" TEXT NOT NULL,
    "askId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" DATETIME,
    "attempts" INTEGER NOT NULL DEFAULT 0
);

-- CreateTable
CREATE TABLE "integrations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "templateId" TEXT NOT NULL,
    "templateVersion" TEXT,
    "label" TEXT NOT NULL,
    "clientIdEnc" BLOB,
    "clientSecretEnc" BLOB,
    "scopes" TEXT NOT NULL DEFAULT '[]',
    "callbackUrl" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "connections" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT,
    "integrationId" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "userId" TEXT,
    "connectionConfigEnc" BLOB,
    "credentialsEnc" BLOB NOT NULL,
    "tokenExpiresAt" DATETIME,
    "tokenType" TEXT,
    "grantedScopes" TEXT NOT NULL DEFAULT '[]',
    "metadataEnc" BLOB,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "lastUsedAt" DATETIME,
    "lastRefreshedAt" DATETIME,
    "lastErrorMessage" TEXT,
    "lastErrorAt" DATETIME,
    "testedAt" DATETIME,
    "consecutiveErrors" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "connections_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "integrations" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "service_integrations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "serviceId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "config" TEXT,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "service_integrations_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "service_integrations_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "services_name_key" ON "services"("name");

-- CreateIndex
CREATE UNIQUE INDEX "repositories_connectionId_fullName_key" ON "repositories"("connectionId", "fullName");

-- CreateIndex
CREATE UNIQUE INDEX "service_repositories_serviceId_repositoryId_subPath_key" ON "service_repositories"("serviceId", "repositoryId", "subPath");

-- CreateIndex
CREATE UNIQUE INDEX "service_dependencies_dependentId_dependencyId_key" ON "service_dependencies"("dependentId", "dependencyId");

-- CreateIndex
CREATE UNIQUE INDEX "events_idempotencyKey_key" ON "events"("idempotencyKey");

-- CreateIndex
CREATE INDEX "events_source_sourceEventId_idx" ON "events"("source", "sourceEventId");

-- CreateIndex
CREATE INDEX "events_receivedAt_idx" ON "events"("receivedAt");

-- CreateIndex
CREATE INDEX "events_processed_idx" ON "events"("processed");

-- CreateIndex
CREATE INDEX "alerts_status_idx" ON "alerts"("status");

-- CreateIndex
CREATE INDEX "alerts_severity_idx" ON "alerts"("severity");

-- CreateIndex
CREATE INDEX "alerts_serviceId_idx" ON "alerts"("serviceId");

-- CreateIndex
CREATE INDEX "alerts_incidentId_idx" ON "alerts"("incidentId");

-- CreateIndex
CREATE INDEX "alerts_triggeredAt_idx" ON "alerts"("triggeredAt");

-- CreateIndex
CREATE INDEX "alerts_fingerprint_idx" ON "alerts"("fingerprint");

-- CreateIndex
CREATE INDEX "alerts_dedupKey_idx" ON "alerts"("dedupKey");

-- CreateIndex
CREATE INDEX "alerts_externalId_idx" ON "alerts"("externalId");

-- CreateIndex
CREATE UNIQUE INDEX "incidents_number_key" ON "incidents"("number");

-- CreateIndex
CREATE INDEX "incidents_status_idx" ON "incidents"("status");

-- CreateIndex
CREATE INDEX "incidents_severity_idx" ON "incidents"("severity");

-- CreateIndex
CREATE INDEX "incidents_priority_idx" ON "incidents"("priority");

-- CreateIndex
CREATE INDEX "incidents_serviceId_idx" ON "incidents"("serviceId");

-- CreateIndex
CREATE INDEX "incidents_triggeredAt_idx" ON "incidents"("triggeredAt");

-- CreateIndex
CREATE INDEX "incidents_priorIncidentId_idx" ON "incidents"("priorIncidentId");

-- CreateIndex
CREATE INDEX "incidents_mergedIntoId_idx" ON "incidents"("mergedIntoId");

-- CreateIndex
CREATE INDEX "attachments_incidentId_idx" ON "attachments"("incidentId");

-- CreateIndex
CREATE INDEX "attachments_investigationId_idx" ON "attachments"("investigationId");

-- CreateIndex
CREATE INDEX "attachments_draftKey_idx" ON "attachments"("draftKey");

-- CreateIndex
CREATE UNIQUE INDEX "threads_harnessThreadId_key" ON "threads"("harnessThreadId");

-- CreateIndex
CREATE INDEX "threads_rootId_idx" ON "threads"("rootId");

-- CreateIndex
CREATE INDEX "threads_parentId_idx" ON "threads"("parentId");

-- CreateIndex
CREATE INDEX "threads_incidentId_idx" ON "threads"("incidentId");

-- CreateIndex
CREATE INDEX "threads_scheduleId_createdAt_idx" ON "threads"("scheduleId", "createdAt");

-- CreateIndex
CREATE INDEX "threads_serviceId_idx" ON "threads"("serviceId");

-- CreateIndex
CREATE INDEX "threads_repositoryId_createdAt_idx" ON "threads"("repositoryId", "createdAt");

-- CreateIndex
CREATE INDEX "threads_incidentId_createdAt_idx" ON "threads"("incidentId", "createdAt");

-- CreateIndex
CREATE INDEX "threads_status_idx" ON "threads"("status");

-- CreateIndex
CREATE INDEX "thread_wakes_state_at_idx" ON "thread_wakes"("state", "at");

-- CreateIndex
CREATE INDEX "thread_wakes_investigationId_kind_state_idx" ON "thread_wakes"("investigationId", "kind", "state");

-- CreateIndex
CREATE INDEX "attention_events_readAt_createdAt_idx" ON "attention_events"("readAt", "createdAt");

-- CreateIndex
CREATE INDEX "attention_events_investigationId_createdAt_idx" ON "attention_events"("investigationId", "createdAt");

-- CreateIndex
CREATE INDEX "pull_requests_repositoryId_idx" ON "pull_requests"("repositoryId");

-- CreateIndex
CREATE UNIQUE INDEX "pull_requests_investigationId_url_key" ON "pull_requests"("investigationId", "url");

-- CreateIndex
CREATE INDEX "checkout_leases_investigationId_idx" ON "checkout_leases"("investigationId");

-- CreateIndex
CREATE INDEX "thread_events_investigationId_seq_idx" ON "thread_events"("investigationId", "seq");

-- CreateIndex
CREATE INDEX "thread_events_investigationId_ordinal_idx" ON "thread_events"("investigationId", "ordinal");

-- CreateIndex
CREATE INDEX "thread_events_investigationId_foldedBy_idx" ON "thread_events"("investigationId", "foldedBy");

-- CreateIndex
CREATE UNIQUE INDEX "thread_events_investigationId_branchId_seq_key" ON "thread_events"("investigationId", "branchId", "seq");

-- CreateIndex
CREATE INDEX "turn_inputs_investigationId_seq_idx" ON "turn_inputs"("investigationId", "seq");

-- CreateIndex
CREATE INDEX "recommendations_investigationId_idx" ON "recommendations"("investigationId");

-- CreateIndex
CREATE INDEX "recommendations_status_idx" ON "recommendations"("status");

-- CreateIndex
CREATE INDEX "recommendations_priority_idx" ON "recommendations"("priority");

-- CreateIndex
CREATE INDEX "timeline_entries_incidentId_idx" ON "timeline_entries"("incidentId");

-- CreateIndex
CREATE INDEX "timeline_entries_occurredAt_idx" ON "timeline_entries"("occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "change_events_dedupeKey_key" ON "change_events"("dedupeKey");

-- CreateIndex
CREATE INDEX "change_events_serviceId_timestamp_idx" ON "change_events"("serviceId", "timestamp");

-- CreateIndex
CREATE INDEX "change_events_timestamp_idx" ON "change_events"("timestamp");

-- CreateIndex
CREATE INDEX "change_events_type_idx" ON "change_events"("type");

-- CreateIndex
CREATE INDEX "incident_similarities_incidentId_idx" ON "incident_similarities"("incidentId");

-- CreateIndex
CREATE INDEX "incident_similarities_similarIncidentId_idx" ON "incident_similarities"("similarIncidentId");

-- CreateIndex
CREATE INDEX "incident_similarities_similarityScore_idx" ON "incident_similarities"("similarityScore");

-- CreateIndex
CREATE UNIQUE INDEX "incident_similarities_incidentId_similarIncidentId_key" ON "incident_similarities"("incidentId", "similarIncidentId");

-- CreateIndex
CREATE INDEX "agent_instances_harness_idx" ON "agent_instances"("harness");

-- CreateIndex
CREATE UNIQUE INDEX "settings_key_key" ON "settings"("key");

-- CreateIndex
CREATE INDEX "composer_drafts_updatedAt_idx" ON "composer_drafts"("updatedAt");

-- CreateIndex
CREATE INDEX "tool_asks_threadId_status_idx" ON "tool_asks"("threadId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_investigationId_key" ON "jobs"("investigationId");

-- CreateIndex
CREATE INDEX "jobs_status_runAt_priority_idx" ON "jobs"("status", "runAt", "priority");

-- CreateIndex
CREATE INDEX "jobs_status_heartbeatAt_idx" ON "jobs"("status", "heartbeatAt");

-- CreateIndex
CREATE INDEX "alert_source_alerts_sourceAlertId_idx" ON "alert_source_alerts"("sourceAlertId");

-- CreateIndex
CREATE INDEX "alert_source_alerts_alertId_resolvedAt_idx" ON "alert_source_alerts"("alertId", "resolvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "alert_source_alerts_alertId_sourceAlertId_key" ON "alert_source_alerts"("alertId", "sourceAlertId");

-- CreateIndex
CREATE INDEX "schedules_enabled_nextRunAt_idx" ON "schedules"("enabled", "nextRunAt");

-- CreateIndex
CREATE INDEX "schedules_repositoryId_idx" ON "schedules"("repositoryId");

-- CreateIndex
CREATE INDEX "schedule_ticks_scheduleId_decidedAt_idx" ON "schedule_ticks"("scheduleId", "decidedAt");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_ticks_scheduleId_scheduledFor_key" ON "schedule_ticks"("scheduleId", "scheduledFor");

-- CreateIndex
CREATE INDEX "schedule_events_scheduleId_createdAt_idx" ON "schedule_events"("scheduleId", "createdAt");

-- CreateIndex
CREATE INDEX "thread_messages_toId_state_idx" ON "thread_messages"("toId", "state");

-- CreateIndex
CREATE INDEX "thread_messages_rootId_idx" ON "thread_messages"("rootId");

-- CreateIndex
CREATE UNIQUE INDEX "thread_messages_fromId_requestId_key" ON "thread_messages"("fromId", "requestId");

-- CreateIndex
CREATE INDEX "message_citations_sourceThreadId_idx" ON "message_citations"("sourceThreadId");

-- CreateIndex
CREATE UNIQUE INDEX "message_citations_threadId_sourceThreadId_sourceKey_key" ON "message_citations"("threadId", "sourceThreadId", "sourceKey");

-- CreateIndex
CREATE INDEX "proposals_threadId_idx" ON "proposals"("threadId");

-- CreateIndex
CREATE INDEX "pending_actions_state_idx" ON "pending_actions"("state");

-- CreateIndex
CREATE INDEX "pending_actions_askId_idx" ON "pending_actions"("askId");

-- CreateIndex
CREATE UNIQUE INDEX "pending_actions_callerId_requestId_key" ON "pending_actions"("callerId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "subagent_sessions_investigationId_sessionId_key" ON "subagent_sessions"("investigationId", "sessionId");

-- CreateIndex
CREATE INDEX "pr_watches_expiresAt_idx" ON "pr_watches"("expiresAt");

-- CreateIndex
CREATE INDEX "pr_polls_nextPollAt_idx" ON "pr_polls"("nextPollAt");

-- CreateIndex
CREATE INDEX "pr_feed_investigationId_idx" ON "pr_feed"("investigationId");

-- CreateIndex
CREATE INDEX "pr_subscriptions_investigationId_idx" ON "pr_subscriptions"("investigationId");

-- CreateIndex
CREATE INDEX "pr_subscriptions_url_state_idx" ON "pr_subscriptions"("url", "state");

-- CreateIndex
CREATE INDEX "pr_subscriptions_prId_idx" ON "pr_subscriptions"("prId");

-- CreateIndex
CREATE INDEX "pr_deliveries_investigationId_state_idx" ON "pr_deliveries"("investigationId", "state");

-- CreateIndex
CREATE INDEX "pr_deliveries_wakeId_idx" ON "pr_deliveries"("wakeId");

-- CreateIndex
CREATE UNIQUE INDEX "pr_deliveries_investigationId_url_dedupeKey_key" ON "pr_deliveries"("investigationId", "url", "dedupeKey");

-- CreateIndex
CREATE INDEX "pr_delivery_members_subscriptionId_state_idx" ON "pr_delivery_members"("subscriptionId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "pr_own_writes_writeKey_key" ON "pr_own_writes"("writeKey");

-- CreateIndex
CREATE INDEX "pr_own_writes_url_idx" ON "pr_own_writes"("url");

-- CreateIndex
CREATE INDEX "cron_jobs_investigationId_idx" ON "cron_jobs"("investigationId");

-- CreateIndex
CREATE INDEX "cron_jobs_nextAt_idx" ON "cron_jobs"("nextAt");

-- CreateIndex
CREATE UNIQUE INDEX "secrets_requested_requestId_key" ON "secrets_requested"("requestId");

-- CreateIndex
CREATE INDEX "secrets_requested_investigationId_idx" ON "secrets_requested"("investigationId");

-- CreateIndex
CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "session_token_key" ON "session"("token");

-- CreateIndex
CREATE INDEX "session_userId_idx" ON "session"("userId");

-- CreateIndex
CREATE INDEX "account_userId_idx" ON "account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "account_issuer_accountId_key" ON "account"("issuer", "accountId");

-- CreateIndex
CREATE UNIQUE INDEX "pairing_link_tokenHash_key" ON "pairing_link"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "device_session_tokenHash_key" ON "device_session"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "device_session_pairingLinkId_key" ON "device_session"("pairingLinkId");

-- CreateIndex
CREATE UNIQUE INDEX "push_subscription_deviceId_key" ON "push_subscription"("deviceId");

-- CreateIndex
CREATE INDEX "push_outbox_deliveredAt_idx" ON "push_outbox"("deliveredAt");

-- CreateIndex
CREATE INDEX "integrations_templateId_idx" ON "integrations"("templateId");

-- CreateIndex
CREATE INDEX "connections_integrationId_userId_idx" ON "connections"("integrationId", "userId");

-- CreateIndex
CREATE INDEX "connections_userId_idx" ON "connections"("userId");

-- CreateIndex
CREATE INDEX "connections_status_idx" ON "connections"("status");

-- CreateIndex
CREATE INDEX "connections_tokenExpiresAt_idx" ON "connections"("tokenExpiresAt");

-- CreateIndex
CREATE INDEX "service_integrations_serviceId_idx" ON "service_integrations"("serviceId");

-- CreateIndex
CREATE INDEX "service_integrations_connectionId_idx" ON "service_integrations"("connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "service_integrations_serviceId_connectionId_key" ON "service_integrations"("serviceId", "connectionId");

CREATE TRIGGER "thread_events_ordinal" AFTER INSERT ON "thread_events"
BEGIN
    UPDATE "threads" SET "eventOrdinal" = "eventOrdinal" + 1 WHERE "id" = NEW."investigationId";
    UPDATE "thread_events" SET "ordinal" = (
        SELECT "eventOrdinal" FROM "threads" WHERE "id" = NEW."investigationId"
    ) WHERE "id" = NEW."id";
END;
