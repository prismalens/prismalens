// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

import assert from "node:assert/strict";
import { checkReport } from "./case-to-report.mjs";
import {
	deliver,
	eventually,
	incidentsFor,
	newAlert,
	runStartedFor,
	scriptedSession,
	serviceWithRepo,
} from "./lib.mjs";

/** @import { Journey, JourneyContext, Target } from "./types.mjs" */

/** The sender probe needs a separate service from the manual report. */
const SERVICE = "sender-probe";

/**
 * An alert opens an incident, the app investigates it unattended and ends with a report
 * from the linked repository, a resolution closes it, and the same alert firing again is linked to
 * the incident it follows. Walks #630, #884 and #981.
 * @type {Journey}
 */
export const alertToReport = {
	name: "alert-to-report",
	title:
		"Given an alert for a mapped service, When it fires, Then an incident opens, the app investigates it unattended and reports, a resolution closes it, and the same alert firing again is linked",
	timeoutMs: 20 * 60_000,
	async run(target, ctx) {
		await investigatedAndResolved(target, ctx);
		await refiresAfterTheOperatorClosed(target, ctx);
		await refiresAfterItsAlertsCleared(target, ctx);
	},
};

/**
 * @param {Target} target
 * @param {JourneyContext} ctx
 */
async function investigatedAndResolved(target, ctx) {
	const { repo } = await serviceWithRepo(target, SERVICE);
	const alert = newAlert(
		{
			alertname: `PackedIntakeProbe${scriptedSession(target, "intake")}`,
			severity: "critical",
			service: SERVICE,
		},
		{
			summary: "Synthetic alert for the packed intake e2e",
			description:
				"POST /api/webhooks/prometheus answers 500 when the bearer token file under the workspace is empty. Find the cause.",
		},
	);

	await deliver(target, alert, "firing");
	ctx.log("OK   POST /api/webhooks/prometheus (firing)");
	const [open, ...others] = await eventually(
		() => incidentsFor(target, alert),
		(found) => found.length > 0,
		"the incident the alert opens",
	);
	assert.deepEqual(others, [], "one alert opened more than one incident");
	assert.ok(
		!["resolved", "closed"].includes(open.status),
		`the incident opened ${open.status}`,
	);
	ctx.log(`OK   open incident #${open.number} carries the alert`);

	const started = await runStartedFor(target, open);
	ctx.investigations.push(started.id);
	ctx.log(`OK   investigation ${started.id} started on its own`);
	await checkReport(target, ctx, started.id, repo);

	await deliver(target, alert, "resolved");
	ctx.log("OK   POST /api/webhooks/prometheus (resolved)");
	const closed = await eventually(
		async () => (await incidentsFor(target, alert))[0],
		(incident) => ["resolved", "closed"].includes(incident?.status),
		`incident #${open.number} to resolve after the resolved delivery`,
	);
	ctx.log(`OK   incident #${closed.number} resolved (status=${closed.status})`);
}

/**
 * @param {Target} target
 * @param {JourneyContext} ctx
 */
async function refiresAfterTheOperatorClosed(target, ctx) {
	const alert = newAlert({ alertname: "PoolCapped", severity: "high" });
	await deliver(target, alert, "firing");
	const [first] = await eventually(
		() => incidentsFor(target, alert),
		(found) => found.length === 1,
		"the first incident",
	);
	await target.api(`/incidents/${first.id}/close`, {
		method: "POST",
		body: { actualCause: "pool capped at 10" },
	});

	await deliver(target, alert, "firing");
	const both = await eventually(
		() => incidentsFor(target, alert),
		(found) => found.length === 2,
		"a new incident after the operator's Resolve",
	);
	const next = both.find((i) => i.id !== first.id);
	const after = await target.api(`/incidents/${next?.id}`);
	assert.equal(after.status, "triggered");
	assert.deepEqual(
		{
			number: after.priorIncident?.number,
			actualCause: after.priorIncident?.actualCause,
		},
		{ number: first.number, actualCause: "pool capped at 10" },
	);
	const old = await target.api(`/incidents/${first.id}`);
	assert.equal(old.status, "closed");
	assert.equal(old.refiredAs?.number, after.number);
	ctx.log(
		`OK   incident #${after.number} names #${first.number}, which names it back`,
	);
}

/**
 * @param {Target} target
 * @param {JourneyContext} ctx
 */
async function refiresAfterItsAlertsCleared(target, ctx) {
	const alert = newAlert({ alertname: "QueueLag", severity: "high" });
	await deliver(target, alert, "firing");
	const [incident] = await eventually(
		() => incidentsFor(target, alert),
		(found) => found.length === 1,
		"the incident",
	);
	await deliver(target, alert, "resolved");
	await eventually(
		() => target.api(`/incidents/${incident.id}`),
		(i) => i.status === "resolved",
		"the incident to resolve when its alerts cleared",
	);

	await deliver(
		target,
		{ ...alert, startsAt: new Date().toISOString() },
		"firing",
	);
	const again = await eventually(
		() => target.api(`/incidents/${incident.id}`),
		(i) => i.status === "triggered",
		"the same incident back",
	);
	assert.equal(again.reopenReason, "flap");
	assert.equal((await incidentsFor(target, alert)).length, 1);
	ctx.log(`OK   incident #${incident.number} is triggered again as a flap`);
}
