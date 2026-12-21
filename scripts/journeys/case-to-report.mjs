// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { reportCitedPaths } from "../lib/cited-paths.mjs";
import { threadPath } from "../lib/thread-paths.mjs";
import {
	ended,
	eventsOf,
	eventually,
	scriptedSession,
	serviceWithRepo,
} from "./lib.mjs";

/** @import { Journey, JourneyContext, Target } from "./types.mjs" */

/** @param {Target} target @param {string} name */
export async function startLinkedReport(target, name) {
	const { repo, service } = await serviceWithRepo(target, name);
	// A schedule names its agent; the one Settings selects is what a manual start used.
	const { selection } = await target.api("/settings/harnesses");
	const schedule = await target.api("/schedules", {
		method: "POST",
		body: {
			name: `${name} report`,
			serviceId: service.id,
			repositoryId: null,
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
		"A scheduled report on a service's repository reports a hypothesis citing files in it",
	timeoutMs: 20 * 60_000,
	async run(target, ctx) {
		const { repo, id } = await startLinkedReport(target, "packed-intake");
		ctx.investigations.push(id);
		await checkReport(target, ctx, id, repo);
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

/** @param {Target} target @param {JourneyContext} ctx @param {string} id @param {string} repo */
export async function checkReport(target, ctx, id, repo) {
	const finished = await waitForRun(target, id);
	assert.equal(
		finished.status,
		"completed",
		`investigation ${id} ended ${finished.status}: ${finished.error ?? ""}`,
	);
	assert.ok(finished.report, `investigation ${id} has no report`);
	const hypotheses = finished.report.hypotheses ?? [];
	assert.ok(
		hypotheses.length > 0,
		`investigation ${id} completed with no hypothesis`,
	);
	const cited = reportCitedPaths(finished.report);
	assert.ok(
		cited.size > 0,
		`report for investigation ${id} cites no file path in any evidence source`,
	);
	// A path counts only inside the repo: an absolute path or a `..` escape is missing however real the file.
	const root = resolve(repo) + sep;
	const missing = [...cited].filter((p) => {
		const abs = resolve(repo, p);
		return !abs.startsWith(root) || !existsSync(abs);
	});
	assert.deepEqual(missing, [], `report cites paths absent from ${repo}`);
	ctx.log(
		`OK   report: ${hypotheses.length} hypothesis(es), ${cited.size} cited path(s) all present`,
	);
}
