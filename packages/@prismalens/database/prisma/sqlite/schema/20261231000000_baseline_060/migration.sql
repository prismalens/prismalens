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
    "updatedAt" DATETIME NOT NULL, "removedAt" DATETIME, "overrides" TEXT, "settingsRevision" INTEGER NOT NULL DEFAULT 0, "missingAt" DATETIME, "lastRoots" TEXT,
    CONSTRAINT "repositories_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "connections" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "thread_wakes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "at" DATETIME NOT NULL,
    "reason" TEXT NOT NULL,
    "payload" TEXT,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" DATETIME, "stoppedAt" DATETIME,
    CONSTRAINT "thread_wakes_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "thread_reads" (
    "threadId" TEXT NOT NULL PRIMARY KEY,
    "generation" INTEGER NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "readAt" DATETIME NOT NULL,
    CONSTRAINT "thread_reads_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "thread_attention" (
    "threadId" TEXT NOT NULL PRIMARY KEY,
    "lastStatus" TEXT,
    "turnEndedAt" DATETIME,
    "follow" TEXT,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "thread_attention_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "attention_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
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
    CONSTRAINT "attention_events_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "pull_requests" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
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
    CONSTRAINT "pull_requests_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "checkout_leases" (
    "canonicalPath" TEXT NOT NULL PRIMARY KEY,
    "generation" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "takenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "checkout_leases_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "thread_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "ordinal" INTEGER NOT NULL DEFAULT 0,
    "branchId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "foldedBy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "thread_events_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "turn_inputs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "attempt" INTEGER NOT NULL,
    "parts" TEXT NOT NULL,
    "chars" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "turn_inputs_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "agent_instances" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "harness" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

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

CREATE TABLE "composer_drafts" (
    "scope" TEXT NOT NULL PRIMARY KEY,
    "rev" INTEGER NOT NULL DEFAULT 0,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "body" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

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

CREATE TABLE "reference_uses" (
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" DATETIME NOT NULL,

    PRIMARY KEY ("kind", "key")
);

CREATE TABLE "schedule_ticks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scheduleId" TEXT NOT NULL,
    "scheduledFor" DATETIME NOT NULL,
    "decidedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "missedCount" INTEGER NOT NULL DEFAULT 0,
    "missedOverflow" BOOLEAN NOT NULL DEFAULT false,
    "threadId" TEXT,
    "revision" INTEGER NOT NULL,
    CONSTRAINT "schedule_ticks_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "schedules" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "schedule_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scheduleId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "deviceId" TEXT,
    "before" TEXT,
    "after" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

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
    "deliveredAt" DATETIME, "stoppedBy" TEXT, "behindApps" TEXT,
    CONSTRAINT "thread_messages_toId_fkey" FOREIGN KEY ("toId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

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

CREATE TABLE "thread_waits" (
    "waiterId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'any',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("waiterId", "targetId"),
    CONSTRAINT "thread_waits_waiterId_fkey" FOREIGN KEY ("waiterId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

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

CREATE TABLE "tree_allowances" (
    "rootId" TEXT NOT NULL PRIMARY KEY,
    "grantedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "grantedBy" TEXT NOT NULL,
    CONSTRAINT "tree_allowances_rootId_fkey" FOREIGN KEY ("rootId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "subagent_sessions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "parentSessionId" TEXT,
    "title" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "canCancel" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    CONSTRAINT "subagent_sessions_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "pr_watches" (
    "prId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "until" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,

    PRIMARY KEY ("prId", "threadId"),
    CONSTRAINT "pr_watches_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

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

CREATE TABLE "pr_feed" (
    "prId" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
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
    CONSTRAINT "pr_feed_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "pr_subscriptions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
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
    "updatedAt" DATETIME NOT NULL, "stoppedAt" DATETIME,
    CONSTRAINT "pr_subscriptions_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "pr_subscriptions_prId_fkey" FOREIGN KEY ("prId") REFERENCES "pull_requests" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "pr_deliveries" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "threadId" TEXT NOT NULL,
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

CREATE TABLE "pr_delivery_members" (
    "deliveryId" INTEGER NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'member',
    "withdrawnBy" TEXT,

    PRIMARY KEY ("deliveryId", "subscriptionId"),
    CONSTRAINT "pr_delivery_members_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "pr_deliveries" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "pr_delivery_members_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "pr_subscriptions" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "pr_own_writes" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "writeKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "threadId" TEXT,
    "by" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "hostId" TEXT,
    "textHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "postedAt" DATETIME
);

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

CREATE TABLE "verification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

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

CREATE TABLE "push_outbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "askId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deliveredAt" DATETIME,
    "attempts" INTEGER NOT NULL DEFAULT 0
);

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

CREATE TABLE "secrets_requested" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fileDelivery" BOOLEAN NOT NULL DEFAULT false,
    "valueEnc" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" DATETIME, "consumedAt" DATETIME,
    CONSTRAINT "secrets_requested_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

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

CREATE TABLE "thread_roots" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "gitDir" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "baseRef" TEXT,
    "settings" TEXT NOT NULL,
    "skipped" TEXT,
    "failure" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "thread_roots_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "schedule_roots" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scheduleId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "gitDir" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "baseRef" TEXT,
    CONSTRAINT "schedule_roots_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "schedules" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "attachments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT,
    "draftKey" TEXT,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "jobs" (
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
, "root" TEXT);

CREATE TABLE "schedules" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "repositoryId" TEXT,
    "brief" TEXT NOT NULL,
    "recurrence" TEXT NOT NULL,
    "harness" TEXT NOT NULL,
    "agentInstance" TEXT,
    "model" TEXT,
    "effort" TEXT,
    "accessLevel" TEXT,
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
    "updatedAt" DATETIME NOT NULL, "fast" BOOLEAN,
    CONSTRAINT "schedules_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "threads" (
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
    "depth" INTEGER NOT NULL DEFAULT 0, "groupId" TEXT REFERENCES "thread_groups" ("id") ON DELETE SET NULL ON UPDATE CASCADE, "listPosition" REAL, "pinPosition" REAL, "placeActionId" TEXT, "settleActionId" TEXT, "fast" BOOLEAN, "toolClientId" TEXT REFERENCES "tool_clients" ("id") ON DELETE SET NULL ON UPDATE CASCADE, "deleteAt" DATETIME, "report" TEXT, "reportedAt" DATETIME, "pausedAt" DATETIME, "pausedBy" TEXT, "pausedCause" TEXT, "reopenedAt" DATETIME, "pausedPass" TEXT, "settledBy" TEXT, "settleEnds" TEXT, "stoppedBy" TEXT,
    CONSTRAINT "threads_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "repositories" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "threads_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "threads" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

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

CREATE TABLE "tool_clients" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "claimedName" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "projects" TEXT,
    "signInId" TEXT,
    "allowedAt" DATETIME NOT NULL,
    "lastUsedAt" DATETIME,
    "offAt" DATETIME,
    "offReason" TEXT,
    "removedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "tool_client_records" (
    "address" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "toolClientId" TEXT,
    "signInId" TEXT,
    "payload" TEXT NOT NULL,
    "usedAt" DATETIME,
    "expiresAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY ("address", "kind", "hash"),
    CONSTRAINT "tool_client_records_toolClientId_fkey" FOREIGN KEY ("toolClientId") REFERENCES "tool_clients" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "tool_client_requests" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "toolClientId" TEXT NOT NULL,
    "signInId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "argsHash" TEXT NOT NULL,
    "targetId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'running',
    "result" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    CONSTRAINT "tool_client_requests_toolClientId_fkey" FOREIGN KEY ("toolClientId") REFERENCES "tool_clients" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "tool_client_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "toolClientId" TEXT NOT NULL,
    "at" DATETIME NOT NULL,
    "by" TEXT NOT NULL,
    "what" TEXT NOT NULL,
    "threadId" TEXT,
    "reason" TEXT,
    "count" INTEGER NOT NULL DEFAULT 1,
    "mergeKey" TEXT,
    CONSTRAINT "tool_client_events_toolClientId_fkey" FOREIGN KEY ("toolClientId") REFERENCES "tool_clients" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tool_client_events_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE "thread_batches" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "action" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'counted',
    "byThread" TEXT,
    "items" TEXT NOT NULL,
    "at" DATETIME,
    "undoUntil" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE "cron_fires" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "jobName" TEXT NOT NULL,
    "dueAt" DATETIME NOT NULL,
    "lastDueAt" DATETIME NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "outcome" TEXT NOT NULL DEFAULT 'waiting',
    "heldBy" TEXT,
    "wakeId" TEXT,
    "runNow" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cron_fires_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "cron_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "schedule" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "recurring" BOOLEAN NOT NULL DEFAULT true,
    "nextAt" DATETIME,
    "expiresAt" DATETIME,
    "lastFiredAt" DATETIME,
    "pendingSince" DATETIME,
    "createdBy" TEXT NOT NULL DEFAULT 'agent',
    "skipIfBusy" BOOLEAN NOT NULL DEFAULT false,
    "pausedAt" DATETIME,
    "stoppedAt" DATETIME,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cron_jobs_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "thread_commands" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "threadId" TEXT NOT NULL,
    "actionId" TEXT NOT NULL,
    "command" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "cwd" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'running',
    "exitCode" INTEGER,
    "signal" TEXT,
    "output" TEXT,
    "outputBytes" INTEGER,
    "error" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME,
    CONSTRAINT "thread_commands_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "queue_items" (
    "ordinal" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'message',
    "senderKind" TEXT NOT NULL,
    "senderId" TEXT,
    "senderName" TEXT,
    "text" TEXT NOT NULL,
    "label" TEXT,
    "extras" TEXT,
    "how" TEXT NOT NULL DEFAULT 'after',
    "nowOrder" INTEGER,
    "nowBy" TEXT,
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "reason" TEXT,
    "reasonSince" DATETIME,
    "dueAt" DATETIME,
    "requestKey" TEXT,
    "requestHash" TEXT,
    "againOf" TEXT,
    "wakeId" TEXT,
    "threadMessageId" TEXT,
    "cronJobId" TEXT,
    "occurrence" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" DATETIME, "passesHold" BOOLEAN NOT NULL DEFAULT false, "editId" TEXT, "editDraft" TEXT, "editedAt" DATETIME,
    CONSTRAINT "queue_items_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "threads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "queue_attempts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "turnSeq" INTEGER,
    "handedOverAt" DATETIME NOT NULL,
    "canProveRead" BOOLEAN NOT NULL DEFAULT false,
    "canShowProgress" BOOLEAN NOT NULL DEFAULT false,
    "takenAt" DATETIME,
    "wentOnAt" DATETIME,
    "readAt" DATETIME,
    "commandRunAt" DATETIME,
    "turnEndedAt" DATETIME,
    "endCause" TEXT,
    "settledAt" DATETIME,
    CONSTRAINT "queue_attempts_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "queue_items" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "pairing_link" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tokenHash" TEXT NOT NULL,
    "label" TEXT,
    "scopes" TEXT NOT NULL DEFAULT '["threads:read","threads:operate"]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    "usedAt" DATETIME
);

CREATE UNIQUE INDEX "repositories_connectionId_fullName_key" ON "repositories"("connectionId", "fullName");

CREATE INDEX "thread_wakes_state_at_idx" ON "thread_wakes"("state", "at");

CREATE INDEX "thread_wakes_threadId_kind_state_idx" ON "thread_wakes"("threadId", "kind", "state");

CREATE INDEX "attention_events_readAt_createdAt_idx" ON "attention_events"("readAt", "createdAt");

CREATE INDEX "attention_events_threadId_createdAt_idx" ON "attention_events"("threadId", "createdAt");

CREATE INDEX "pull_requests_repositoryId_idx" ON "pull_requests"("repositoryId");

CREATE UNIQUE INDEX "pull_requests_threadId_url_key" ON "pull_requests"("threadId", "url");

CREATE INDEX "checkout_leases_threadId_idx" ON "checkout_leases"("threadId");

CREATE INDEX "thread_events_threadId_seq_idx" ON "thread_events"("threadId", "seq");

CREATE INDEX "thread_events_threadId_ordinal_idx" ON "thread_events"("threadId", "ordinal");

CREATE INDEX "thread_events_threadId_foldedBy_idx" ON "thread_events"("threadId", "foldedBy");

CREATE UNIQUE INDEX "thread_events_threadId_branchId_seq_key" ON "thread_events"("threadId", "branchId", "seq");

CREATE INDEX "turn_inputs_threadId_seq_idx" ON "turn_inputs"("threadId", "seq");

CREATE INDEX "agent_instances_harness_idx" ON "agent_instances"("harness");

CREATE UNIQUE INDEX "settings_key_key" ON "settings"("key");

CREATE INDEX "composer_drafts_updatedAt_idx" ON "composer_drafts"("updatedAt");

CREATE INDEX "tool_asks_threadId_status_idx" ON "tool_asks"("threadId", "status");

CREATE INDEX "schedule_ticks_scheduleId_decidedAt_idx" ON "schedule_ticks"("scheduleId", "decidedAt");

CREATE UNIQUE INDEX "schedule_ticks_scheduleId_scheduledFor_key" ON "schedule_ticks"("scheduleId", "scheduledFor");

CREATE INDEX "schedule_events_scheduleId_createdAt_idx" ON "schedule_events"("scheduleId", "createdAt");

CREATE INDEX "thread_messages_toId_state_idx" ON "thread_messages"("toId", "state");

CREATE INDEX "thread_messages_rootId_idx" ON "thread_messages"("rootId");

CREATE UNIQUE INDEX "thread_messages_fromId_requestId_key" ON "thread_messages"("fromId", "requestId");

CREATE INDEX "message_citations_sourceThreadId_idx" ON "message_citations"("sourceThreadId");

CREATE UNIQUE INDEX "message_citations_threadId_sourceThreadId_sourceKey_key" ON "message_citations"("threadId", "sourceThreadId", "sourceKey");

CREATE INDEX "proposals_threadId_idx" ON "proposals"("threadId");

CREATE INDEX "pending_actions_state_idx" ON "pending_actions"("state");

CREATE INDEX "pending_actions_askId_idx" ON "pending_actions"("askId");

CREATE UNIQUE INDEX "pending_actions_callerId_requestId_key" ON "pending_actions"("callerId", "requestId");

CREATE UNIQUE INDEX "subagent_sessions_threadId_sessionId_key" ON "subagent_sessions"("threadId", "sessionId");

CREATE INDEX "pr_watches_expiresAt_idx" ON "pr_watches"("expiresAt");

CREATE INDEX "pr_polls_nextPollAt_idx" ON "pr_polls"("nextPollAt");

CREATE INDEX "pr_feed_threadId_idx" ON "pr_feed"("threadId");

CREATE INDEX "pr_subscriptions_threadId_idx" ON "pr_subscriptions"("threadId");

CREATE INDEX "pr_subscriptions_url_state_idx" ON "pr_subscriptions"("url", "state");

CREATE INDEX "pr_subscriptions_prId_idx" ON "pr_subscriptions"("prId");

CREATE INDEX "pr_deliveries_threadId_state_idx" ON "pr_deliveries"("threadId", "state");

CREATE INDEX "pr_deliveries_wakeId_idx" ON "pr_deliveries"("wakeId");

CREATE UNIQUE INDEX "pr_deliveries_threadId_url_dedupeKey_key" ON "pr_deliveries"("threadId", "url", "dedupeKey");

CREATE INDEX "pr_delivery_members_subscriptionId_state_idx" ON "pr_delivery_members"("subscriptionId", "state");

CREATE UNIQUE INDEX "pr_own_writes_writeKey_key" ON "pr_own_writes"("writeKey");

CREATE INDEX "pr_own_writes_url_idx" ON "pr_own_writes"("url");

CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

CREATE UNIQUE INDEX "session_token_key" ON "session"("token");

CREATE INDEX "session_userId_idx" ON "session"("userId");

CREATE INDEX "account_userId_idx" ON "account"("userId");

CREATE UNIQUE INDEX "account_issuer_accountId_key" ON "account"("issuer", "accountId");

CREATE UNIQUE INDEX "device_session_tokenHash_key" ON "device_session"("tokenHash");

CREATE UNIQUE INDEX "device_session_pairingLinkId_key" ON "device_session"("pairingLinkId");

CREATE UNIQUE INDEX "push_subscription_deviceId_key" ON "push_subscription"("deviceId");

CREATE INDEX "push_outbox_deliveredAt_idx" ON "push_outbox"("deliveredAt");

CREATE INDEX "integrations_templateId_idx" ON "integrations"("templateId");

CREATE INDEX "connections_integrationId_userId_idx" ON "connections"("integrationId", "userId");

CREATE INDEX "connections_userId_idx" ON "connections"("userId");

CREATE INDEX "connections_status_idx" ON "connections"("status");

CREATE INDEX "connections_tokenExpiresAt_idx" ON "connections"("tokenExpiresAt");

CREATE UNIQUE INDEX "secrets_requested_requestId_key" ON "secrets_requested"("requestId");

CREATE INDEX "secrets_requested_threadId_idx" ON "secrets_requested"("threadId");

CREATE UNIQUE INDEX "project_members_repositoryId_path_key" ON "project_members"("repositoryId", "path");

CREATE UNIQUE INDEX "project_members_repositoryId_destination_key" ON "project_members"("repositoryId", "destination");

CREATE UNIQUE INDEX "thread_roots_threadId_position_key" ON "thread_roots"("threadId", "position");

CREATE UNIQUE INDEX "thread_roots_threadId_memberId_key" ON "thread_roots"("threadId", "memberId");

CREATE UNIQUE INDEX "schedule_roots_scheduleId_position_key" ON "schedule_roots"("scheduleId", "position");

CREATE UNIQUE INDEX "schedule_roots_scheduleId_memberId_key" ON "schedule_roots"("scheduleId", "memberId");

CREATE INDEX "attachments_threadId_idx" ON "attachments"("threadId");

CREATE INDEX "attachments_draftKey_idx" ON "attachments"("draftKey");

CREATE UNIQUE INDEX "jobs_threadId_key" ON "jobs"("threadId");

CREATE INDEX "jobs_status_runAt_priority_idx" ON "jobs"("status", "runAt", "priority");

CREATE INDEX "jobs_status_heartbeatAt_idx" ON "jobs"("status", "heartbeatAt");

CREATE INDEX "schedules_enabled_nextRunAt_idx" ON "schedules"("enabled", "nextRunAt");

CREATE INDEX "schedules_repositoryId_idx" ON "schedules"("repositoryId");

CREATE UNIQUE INDEX "threads_harnessThreadId_key" ON "threads"("harnessThreadId");

CREATE INDEX "threads_rootId_idx" ON "threads"("rootId");

CREATE INDEX "threads_parentId_idx" ON "threads"("parentId");

CREATE INDEX "threads_scheduleId_createdAt_idx" ON "threads"("scheduleId", "createdAt");

CREATE INDEX "threads_repositoryId_createdAt_idx" ON "threads"("repositoryId", "createdAt");

CREATE INDEX "threads_status_idx" ON "threads"("status");

CREATE INDEX "thread_groups_parentGroupId_position_idx" ON "thread_groups"("parentGroupId", "position");

CREATE INDEX "threads_groupId_listPosition_idx" ON "threads"("groupId", "listPosition");

CREATE INDEX "threads_pinPosition_idx" ON "threads"("pinPosition");

CREATE INDEX "threads_toolClientId_idx" ON "threads"("toolClientId");

CREATE UNIQUE INDEX "tool_clients_signInId_key" ON "tool_clients"("signInId");

CREATE INDEX "tool_client_records_signInId_idx" ON "tool_client_records"("signInId");

CREATE INDEX "tool_client_records_toolClientId_idx" ON "tool_client_records"("toolClientId");

CREATE INDEX "tool_client_records_expiresAt_idx" ON "tool_client_records"("expiresAt");

CREATE INDEX "tool_client_requests_finishedAt_idx" ON "tool_client_requests"("finishedAt");

CREATE UNIQUE INDEX "tool_client_requests_toolClientId_key_key" ON "tool_client_requests"("toolClientId", "key");

CREATE INDEX "tool_client_events_toolClientId_at_idx" ON "tool_client_events"("toolClientId", "at");

CREATE INDEX "tool_client_events_threadId_idx" ON "tool_client_events"("threadId");

CREATE UNIQUE INDEX "tool_client_events_toolClientId_mergeKey_key" ON "tool_client_events"("toolClientId", "mergeKey");

CREATE INDEX "threads_deleteAt_idx" ON "threads"("deleteAt");

CREATE INDEX "thread_batches_createdAt_idx" ON "thread_batches"("createdAt");

CREATE INDEX "cron_jobs_threadId_idx" ON "cron_jobs"("threadId");

CREATE INDEX "cron_jobs_nextAt_idx" ON "cron_jobs"("nextAt");

CREATE INDEX "cron_fires_threadId_outcome_idx" ON "cron_fires"("threadId", "outcome");

CREATE UNIQUE INDEX "cron_fires_jobId_dueAt_key" ON "cron_fires"("jobId", "dueAt");

CREATE UNIQUE INDEX "thread_commands_actionId_key" ON "thread_commands"("actionId");

CREATE INDEX "thread_commands_threadId_startedAt_idx" ON "thread_commands"("threadId", "startedAt");

CREATE INDEX "thread_commands_state_idx" ON "thread_commands"("state");

CREATE UNIQUE INDEX "queue_items_id_key" ON "queue_items"("id");

CREATE UNIQUE INDEX "queue_items_requestKey_key" ON "queue_items"("requestKey");

CREATE INDEX "queue_items_threadId_state_ordinal_idx" ON "queue_items"("threadId", "state", "ordinal");

CREATE INDEX "queue_items_state_dueAt_idx" ON "queue_items"("state", "dueAt");

CREATE INDEX "queue_items_wakeId_idx" ON "queue_items"("wakeId");

CREATE INDEX "queue_items_threadMessageId_idx" ON "queue_items"("threadMessageId");

CREATE UNIQUE INDEX "queue_items_cronJobId_occurrence_key" ON "queue_items"("cronJobId", "occurrence");

CREATE INDEX "queue_attempts_itemId_idx" ON "queue_attempts"("itemId");

CREATE INDEX "queue_attempts_jobId_turnEndedAt_idx" ON "queue_attempts"("jobId", "turnEndedAt");

CREATE UNIQUE INDEX "pairing_link_tokenHash_key" ON "pairing_link"("tokenHash");

CREATE TRIGGER "thread_events_ordinal" AFTER INSERT ON "thread_events"
BEGIN
    UPDATE "threads" SET "eventOrdinal" = "eventOrdinal" + 1 WHERE "id" = NEW."threadId";
    UPDATE "thread_events" SET "ordinal" = (
        SELECT "eventOrdinal" FROM "threads" WHERE "id" = NEW."threadId"
    ) WHERE "id" = NEW."id";
END;
