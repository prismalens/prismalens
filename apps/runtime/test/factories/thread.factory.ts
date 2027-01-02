// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { faker } from "@faker-js/faker";
import type { Thread } from "../../src/store/index.js";

/**
 * Factory for Thread test data
 */
export class ThreadFactory {
	static create(overrides?: Partial<Thread>): Thread {
		const status = faker.helpers.arrayElement([
			"pending",
			"running",
			"completed",
			"failed",
		]);
		return {
			id: faker.string.uuid(),
			tenantId: null,
			repositoryId: null,
			scheduleId: null,
			scheduleRevision: null,
			configSnapshot: null,
			status,
			summary: faker.lorem.paragraph(),
			overlay: null,
			harnessThreadId: null,
			harness: null,
			agentInstance: null,
			model: null,
			effort: null,
			speed: null,
			usage: null,
			stopRequestedAt: null,
			stoppedBy: null,
			awaitingApprovalAt: null,
			agentCommands: null,
			lastVisitedAt: null,
			pausedAt: null,
			pausedBy: null,
			pausedCause: null,
			pausedPass: null,
			settledAt: null,
			reopenedAt: null,
			settledBy: null,
			settleEnds: null,
			teardownAt: null,
			autoPause: null,
			unitsReleasedAt: null,
			endedNote: null,
			pinnedAt: null,
			archivedAt: null,
			lastActivityAt: null,
			eventOrdinal: 0,
			eventGeneration: 0,
			eventsLost: 0,
			limitResetsAt: null,
			autoResume: null,
			autoSettle: "default",
			lastPersonMessageAt: null,
			agentPlan: null,
			parentId: null,
			groupId: null,
			listPosition: null,
			pinPosition: null,
			placeActionId: null,
			settleActionId: null,
			rootId: null,
			role: null,
			depth: 0,
			toolClientId: null,
			deleteAt: null,
			report: null,
			reportedAt: null,
			acpSessionId: null,
			agentSessions: null,
			workspace: null,
			keptWorktrees: null,
			startedAt: status === "pending" ? null : faker.date.recent(),
			completedAt: null,
			error: null,
			triggerType: null,
			triggerReason: null,
			agentMode: null,
			accessLevel: null,
			title: null,
			titleSetBy: null,
			helperPlace: null,
			liveTurn: null,
			lastTurnOutcome: null,
			endReason: null,
			cutTurnId: null,
			cutCause: null,
			cutLogin: null,
			preRun: null,
			origin: "local",
			schemaVersion: 1,
			createdAt: faker.date.recent(),
			updatedAt: faker.date.recent(),
			...overrides,
		};
	}

	static createMany(count: number, overrides?: Partial<Thread>): Thread[] {
		return Array.from({ length: count }, () => ThreadFactory.create(overrides));
	}
}
