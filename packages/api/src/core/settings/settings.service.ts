// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import { Injectable, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { removeAllAttachmentFiles } from "../../modules/investigations/attachments.service.js";
import { removeInstanceDir } from "../harness/agent-instance.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { RUNS_IN_FLIGHT, type RunsInFlight } from "../runs-in-flight.js";

/** Raised inside the reset transaction, so a run that starts mid-reset still stops it. */
export class ActiveRunsError extends Error {
	constructor(readonly count: number) {
		super(
			`${count} investigation(s) are queued or running. Cancel them, or wait for them to finish, then reset.`,
		);
		this.name = "ActiveRunsError";
	}
}

type LiveRunCounts = Pick<PrismaService, "investigation" | "job">;

/** Runs still live: a cancelled run's job keeps writing until it unwinds, so it counts too (#1372). */
async function liveRuns(db: LiveRunCounts): Promise<number> {
	const where = { status: { in: ["pending", "running"] } };
	const [runs, jobs] = await Promise.all([
		db.investigation.count({ where }),
		db.job.count({ where }),
	]);
	return Math.max(runs, jobs);
}

/** Raised when something tries to create a run while a reset is in flight. */
export class ResetInProgressError extends Error {
	constructor() {
		super(
			"A reset is in progress. Wait for it to finish, then start the investigation again.",
		);
		this.name = "ResetInProgressError";
	}
}

@Injectable()
export class SettingsService {
	constructor(
		private prisma: PrismaService,
		// Resolved per reset by token: dispatch reads the resetting flag, so importing it would loop.
		@Optional() private readonly moduleRef?: ModuleRef,
	) {}

	/** Runs this process still holds; a test builds the service without a dispatcher. */
	private runsInFlight(): number {
		return (
			this.moduleRef
				?.get<RunsInFlight>(RUNS_IN_FLIGHT, { strict: false })
				.runsInFlight() ?? 0
		);
	}

	/**
	 * True while a reset transaction is open (#662 review).
	 *
	 * SQLite serialises writers and `startOrGet` does its check and its insert
	 * in one transaction, so a count+delete and a create cannot interleave.
	 * What is left is ordering: a create that commits *after* the reset commits
	 * lands on an incident row the reset just deleted, and fails on the foreign
	 * key (Prisma P2003) rather than telling anyone why. This flag closes that
	 * window at the front — `investigations.service.ts::startOrGet` refuses
	 * while it is set — and the P2003 mapping there covers the create that was
	 * already in flight when it went up.
	 *
	 * In-memory is enough because the workspace lock guarantees one process per
	 * workspace; two processes cannot both be resetting the same database.
	 */
	private resetting = false;
	/**
	 * Bumped once per completed reset. A caller that saw one value before its
	 * work and a different one after knows a reset landed in between, even
	 * though {@link isResetting} is false again by then. That is what lets
	 * `startOrGet` tell "the incident was deleted underneath me" from an
	 * unrelated foreign-key violation, instead of blaming every P2003 on a
	 * reset that may never have happened.
	 */
	private resets = 0;

	isResetting(): boolean {
		return this.resetting;
	}

	/** A token that changes whenever a reset completes. Opaque to callers. */
	resetGeneration(): number {
		return this.resets;
	}

	/** True if a reset is running now, or finished since `generation` was read. */
	resetSince(generation: number): boolean {
		return this.resetting || this.resets !== generation;
	}

	/** Holds {@link resetting} for the duration of `run`, whatever it throws. */
	private async whileResetting<T>(run: () => Promise<T>): Promise<T> {
		this.resetting = true;
		try {
			return await run();
		} finally {
			this.resetting = false;
			this.resets += 1;
		}
	}

	// =============================================================================
	// DANGER ZONE OPERATIONS
	// =============================================================================

	/** Investigations queued or running; a reset under them deletes rows a run is still writing (#605 edge 28). */
	async activeRunCount(): Promise<number> {
		return Math.max(await liveRuns(this.prisma), this.runsInFlight());
	}

	/**
	 * The same count, inside the caller's transaction. Checking before the
	 * transaction is a check-then-act: a run claimed between the count and the
	 * deletes would have its rows deleted underneath it (#662 review). SQLite is
	 * serializable, so a count inside the transaction that deletes is decisive.
	 */
	private async refuseIfRunning(tx: LiveRunCounts): Promise<void> {
		const active = Math.max(await liveRuns(tx), this.runsInFlight());
		if (active > 0) throw new ActiveRunsError(active);
	}

	async resetData() {
		return this.whileResetting(() => this.deleteAllData());
	}

	private async deleteAllData() {
		await this.prisma.$transaction(async (tx) => {
			await this.refuseIfRunning(tx as never);
			await tx.recommendation.deleteMany({});
			await tx.prDelivery.deleteMany({});
			// No relation reaches it: it holds PR URLs, account names and text hashes (#1179).
			await tx.prOwnWrite.deleteMany({});
			await tx.investigation.deleteMany({});
			await tx.timelineEntry.deleteMany({});
			await tx.attachment.deleteMany({});
			await tx.incident.deleteMany({});
			await tx.alert.deleteMany({});
			await tx.event.deleteMany({});
		});
		removeAllAttachmentFiles();

		return { success: true, message: "All data has been reset" };
	}

	async factoryReset() {
		return this.whileResetting(() => this.deleteEverything());
	}

	private async deleteEverything() {
		// FK-safe deletion order: children before parents.
		// Includes auth tables so setup wizard can be re-entered after reset.
		const instances = await this.prisma.agentInstance.findMany({
			select: { id: true },
		});
		await this.prisma.$transaction(async (tx) => {
			await this.refuseIfRunning(tx as never);
			// Deep children first (no dependents)
			await tx.recommendation.deleteMany({});
			await tx.prDelivery.deleteMany({});
			// No relation reaches it: it holds PR URLs, account names and text hashes (#1179).
			await tx.prOwnWrite.deleteMany({});
			await tx.investigation.deleteMany({});
			await tx.timelineEntry.deleteMany({});
			await tx.changeEvent.deleteMany({});
			await tx.attachment.deleteMany({});
			// Incident/Alert (after investigations, timelines)
			await tx.incident.deleteMany({});
			await tx.alert.deleteMany({});
			await tx.event.deleteMany({});
			// Service hierarchy
			await tx.serviceIntegration.deleteMany({});
			await tx.serviceDependency.deleteMany({});
			await tx.service.deleteMany({});
			// Integrations (after serviceIntegrations)
			await tx.connection.deleteMany({});
			// Registered integrations hold encrypted OAuth client secrets.
			await tx.integration.deleteMany({});
			await tx.setting.deleteMany({});
			await tx.agentInstance.deleteMany({});
		});
		removeAllAttachmentFiles();
		for (const { id } of instances) removeInstanceDir(id);

		return { success: true, message: "Factory reset complete" };
	}
}
