// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { faker } from "@faker-js/faker";
import type { Investigation } from "@prismalens/database";

/**
 * Factory for Investigation test data
 */
export class InvestigationFactory {
	static create(overrides?: Partial<Investigation>): Investigation {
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
			rootCause: faker.lorem.sentence(),
			rootCauseCategory: faker.helpers.arrayElement([
				"code",
				"config",
				"infrastructure",
				"external",
				"unknown",
			]),
			overlay: null,
			harnessThreadId: null,
			harness: null,
			agentInstance: null,
			model: null,
			effort: null,
			fast: null,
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
			kind: "chat",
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

	static createMany(
		count: number,
		overrides?: Partial<Investigation>,
	): Investigation[] {
		return Array.from({ length: count }, () =>
			InvestigationFactory.create(overrides),
		);
	}
}
