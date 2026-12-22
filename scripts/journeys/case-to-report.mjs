// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { threadPath } from "../lib/thread-paths.mjs";
import {
	ended,
	eventsOf,
	eventually,
	projectWithRepo,
	scriptedSession,
} from "./lib.mjs";

/** @import { Journey, JourneyContext, Target } from "./types.mjs" */

/** @param {Target} target @param {string} name */
export async function startLinkedReport(target, name) {
	const { repo, project } = await projectWithRepo(target, name);
	// A schedule names its agent; the one Settings selects is what a manual start used.
	const { selection } = await target.api("/settings/harnesses");
	const schedule = await target.api("/schedules", {
		method: "POST",
		body: {
			name: `${name} report`,
			serviceId: null,
			repositoryId: project.id,
			runbook: null,
			brief: `Empty token file${scriptedSession(target, "intake")}. The receiver answers 500 when the bearer token file is empty. Find the cause.`,
			recurrence: { type: "cron", expr: "0 9 1 1 *", timezone: "UTC" },
			harness: selection.harness,
			model: null,
			effort: null,
			accessLevel: "supervised",
			report: true,
			// The ask waits in the thread, so waitForRun answers it as the person would.
			whenAsks: "wait",
			missedPolicy: "run_once",
			catchUpMinutes: 60,
		},
	});
	const tick = await target.api(`/schedules/${schedule.id}/run`, {
		method: "POST",
	});
	assert.ok(tick.run, `no run for the tick: ${JSON.stringify(tick)}`);
	return { repo, id: tick.run.id };
}

/** @type {Journey} */
export const caseToReport = {
	name: "case-to-report",
	title:
		"A scheduled run on a project's repository completes, its ask answered in the thread",
	timeoutMs: 20 * 60_000,
	async run(target, ctx) {
		const { id } = await startLinkedReport(target, "packed-intake");
		ctx.investigations.push(id);
		await checkCompleted(target, ctx, id);
		if (target.agent !== "scripted") return;
		const events = await eventsOf(target, id);
		assert.deepEqual(
			events
				.filter((e) => e.kind === "permission_answer")
				.map((e) => e.outcome),
			["denied"],
		);
	},
};

/** @param {Target} target @param {string} id */
export async function waitForRun(target, id) {
	return eventually(
		async () => {
			const body = await target.api(threadPath(id));
			const run = body.investigation ?? body;
			// No operator is present, and a live run can point at a personal checkout.
			if (run.awaitingApprovalAt && !ended(run)) {
				const { asks } = await target.api("/threads/asks");
				for (const { ask, ended: closed } of asks) {
					if (closed || ask.threadId !== id || ask.kind !== "permission")
						continue;
					await target.api(`${threadPath(id)}/asks/${ask.askId}`, {
						method: "POST",
						body: { decision: "deny" },
					});
				}
			}
			return run;
		},
		ended,
		`investigation ${id} to reach a terminal state`,
		target.runTimeoutMs,
	);
}

/** @param {Target} target @param {JourneyContext} ctx @param {string} id */
export async function checkCompleted(target, ctx, id) {
	const finished = await waitForRun(target, id);
	assert.equal(
		finished.status,
		"completed",
		`investigation ${id} ended ${finished.status}: ${finished.error ?? ""}`,
	);
	ctx.log(`OK   run ${id} completed`);
}
