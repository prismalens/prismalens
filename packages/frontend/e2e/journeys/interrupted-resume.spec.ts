// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import {
	THREAD_RECORDS_PATH,
	threadPath,
} from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import {
	fireIncident,
	LIVE,
	readableTitle,
	visit,
	waitForRun,
} from "../steps/product";

/**
 * Resume on a run a restart cut off takes up that same run, from the inbox and
 * the overview, never a new investigation (#1010 finding 6, adversary OBJ-005).
 */

const CUT = {
	turnId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
	cause: "restart",
};

/** This stack can't restart mid-test, so the failed run reads as one a restart left for you (the API scenarios make the real one, #981). */
async function readAsInterrupted(page: Page, runId: string) {
	await page.route(
		(url) =>
			url.pathname.startsWith("/api/incidents") ||
			url.pathname.startsWith(`/api${THREAD_RECORDS_PATH}`) ||
			url.pathname === `/api${threadPath(runId)}`,
		async (route) => {
			if (route.request().method() !== "GET") return route.fallback();
			const res = await route.fetch();
			const body = await res.json().catch(() => null);
			if (body?.id === runId) {
				body.endReason = "interrupted";
				body.error = "Not resumed: Resume after a restart is off.";
				body.cut = CUT;
			}
			const incidents = Array.isArray(body?.data) ? body.data : [body];
			for (const i of incidents)
				for (const r of i?.investigations ?? [])
					if (r.id === runId) {
						r.endReason = "interrupted";
						r.error = "Not resumed: Resume after a restart is off.";
						r.cut = CUT;
					}
			await route.fulfill({ response: res, json: body });
		},
	);
}

test("Resume on an interrupted run keeps its id and names the turn it continues, from the inbox and the overview", async ({
	page,
	alertmanager,
	deliverWebhook,
	unique,
}) => {
	const made = await fireIncident(page, alertmanager, deliverWebhook, {
		name: unique("InterruptedResume"),
		service: LIVE,
		session: "failure",
	});
	const run = await waitForRun(
		page,
		made.id,
		(r) => r.status === "failed",
		"the run to end failed",
	);
	await readAsInterrupted(page, run.id);
	const resumed: string[] = [];
	const bodies: unknown[] = [];
	await page.route("**/api/threads/*/resume", async (route) => {
		resumed.push(new URL(route.request().url()).pathname);
		bodies.push(route.request().postDataJSON());
		const own = await page.request.get(`/api${threadPath(run.id)}`);
		await route.fulfill({ status: 200, json: await own.json() });
	});
	await page.route(`**/api/incidents/${made.id}/investigate`, (route) =>
		route.abort(),
	);
	const started: string[] = [];
	page.on("request", (r) => {
		if (r.url().includes(`/api/incidents/${made.id}/investigate`))
			started.push(r.url());
	});

	await visit(page, "/incidents");
	await page.getByTestId("incidents-filter").fill(made.title);
	const group = page.locator(
		'[data-testid="needs-group"][data-need="interrupted"]',
	);
	await expect(group).toContainText("Run interrupted");
	const row = group
		.getByTestId("inbox-row")
		.filter({ hasText: readableTitle(made.title) });
	await expect(row.getByTestId("inbox-row-action")).toHaveText("Resume");
	await row.getByTestId("inbox-row-action").click();
	await expect.poll(() => resumed).toEqual([`/api/threads/${run.id}/resume`]);

	await visit(page, `/incidents/${made.id}`);
	await expect(page.getByTestId("run-strip-label")).toHaveText(
		/interrupted, PrismaLens restarted, not resumed$/,
		{ timeout: 15_000 },
	);
	await expect(page.getByTestId("situation-brief")).toContainText(
		"was interrupted when PrismaLens restarted",
	);
	await page.getByTestId("run-strip-resume").click();
	await expect
		.poll(() => resumed)
		.toEqual([
			`/api/threads/${run.id}/resume`,
			`/api/threads/${run.id}/resume`,
		]);
	expect(bodies).toEqual([{ turnId: CUT.turnId }, { turnId: CUT.turnId }]);
	expect(started).toEqual([]);
});
