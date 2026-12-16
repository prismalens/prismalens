// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { reportCitedPaths } from "../lib/cited-paths.mjs";
import { threadPath } from "../lib/thread-paths.mjs";
import { ended, eventually, scriptedSession, serviceWithRepo } from "./lib.mjs";

/** @import { Journey, JourneyContext, Target } from "./types.mjs" */

/** @param {Target} target @param {string} name */
export async function startLinkedReport(target, name) {
	const { repo, service } = await serviceWithRepo(target, name);
	const incident = await target.api("/incidents", {
		method: "POST",
		body: {
			serviceId: service.id,
			title: `Empty token file${scriptedSession(target, "intake")}`,
			description:
				"The receiver answers 500 when the bearer token file is empty. Find the cause.",
			severity: "critical",
		},
	});
	const { investigationId: id } = await target.api(
		`/incidents/${incident.id}/investigate`,
		{
			method: "POST",
			body: {},
		},
	);
	return { repo, id };
}

/** @type {Journey} */
export const caseToReport = {
	name: "case-to-report",
	title:
		"A manual investigation on a linked case reports a hypothesis citing files in its repository",
	timeoutMs: 20 * 60_000,
	async run(target, ctx) {
		const { repo, id } = await startLinkedReport(target, "packed-intake");
		ctx.investigations.push(id);
		await checkReport(target, ctx, id, repo);
	},
};

/** @param {Target} target @param {JourneyContext} ctx @param {string} id @param {string} repo */
export async function checkReport(target, ctx, id, repo) {
	const finished = await eventually(
		async () => {
			const body = await target.api(`${threadPath(id)}`);
			return body.investigation ?? body;
		},
		ended,
		`investigation ${id} to reach a terminal state`,
		target.runTimeoutMs,
	);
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
