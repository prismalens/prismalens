// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:incidents/run

import { expect, type Page } from "@playwright/test";
import { isWorkflowTerminal } from "@prismalens/contracts";
import {
	THREAD_RECORDS_PATH,
	threadPath,
} from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import {
	detail,
	fireIncident,
	LIVE,
	visit,
	waitFor,
	waitForRun,
} from "../steps/product";

/**
 * The run strip's Retry run and Resume actions (#1020, commit 0ff09f98).
 */

// Resume continues the cut turn by its id (#1334 L3), so the routed run carries one.
const CUT = {
	turnId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b",
	cause: "restart",
};

// This stack cannot restart mid-test, so the failed run reads as interrupted via API routing.
async function readAsInterrupted(page: Page, runId: string) {
	await page.route(
		(url) =>
			url.pathname.startsWith("/api/incidents") ||
			url.pathname.startsWith(`/api${THREAD_RECORDS_PATH}`),
		async (route) => {
			if (route.request().method() !== "GET") return route.fallback();
			const res = await route.fetch();
			const body = await res.json().catch(() => null);
			if (
				route
					.request()
					.url()
					.includes(`/api${threadPath(runId)}`)
			) {
				if (body) {
					body.endReason = "interrupted";
					body.error = "Not resumed: Resume after a restart is off.";
					body.cut = CUT;
				}
			} else {
				const incidents = Array.isArray(body?.data) ? body.data : [body];
				for (const i of incidents)
					for (const r of i?.investigations ?? [])
						if (r.id === runId) {
							r.endReason = "interrupted";
							r.error = "Not resumed: Resume after a restart is off.";
							r.cut = CUT;
						}
			}
			await route.fulfill({ response: res, json: body });
		},
	);
}

test.describe("Run strip retry (#1020)", () => {
	test("a failed investigation's run page shows Retry and starts a new run, which ends failed for the same reason", async ({
		page,
		alertmanager,
		deliverWebhook,
		unique,
	}) => {
		// `failure` now ends as a rejected API key, whose dock offers Try again instead (stripRetry).
		const made = await fireIncident(page, alertmanager, deliverWebhook, {
			name: unique("RunRetryFailed"),
			service: LIVE,
			session: "not-signed-in",
		});
		const run = await waitForRun(
			page,
			made.id,
			(r) => r.status === "failed",
			"the run to end failed",
		);

		await visit(
			page,
			`/incidents/${made.id}/conversation?investigation=${run.id}`,
		);
		await expect(page.getByTestId("run-page")).toBeVisible();

		const retry = page.getByTestId("run-strip-retry");
		await expect(retry).toBeVisible();
		await expect(retry).toHaveText("Retry");

		await retry.click();

		// The new run opens in place of the failed one; the incident holds both.
		await expect(page).toHaveURL(/investigation=(?!new)[0-9a-f-]{36}/);
		await expect(page).not.toHaveURL(new RegExp(`investigation=${run.id}`));
		await waitFor(
			async () =>
				(await detail(page, made.id)).investigations?.length === 2
					? true
					: undefined,
			"the retried run",
		);
		// Ended before teardown, which would otherwise cancel it mid-run and skip its own failed write.
		const retried = await waitForRun(
			page,
			made.id,
			(r) => r.id !== run.id && isWorkflowTerminal(r.status),
			"the retried run to end",
		);
		expect(retried.status).toBe("failed");
	});

	test("an interrupted run shows Resume and no Retry run", async ({
		page,
		alertmanager,
		deliverWebhook,
		unique,
	}) => {
		const made = await fireIncident(page, alertmanager, deliverWebhook, {
			name: unique("RunRetryInterrupted"),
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

		await visit(
			page,
			`/incidents/${made.id}/conversation?investigation=${run.id}`,
		);
		await expect(page.getByTestId("run-page")).toBeVisible();
		await expect(page.getByTestId("run-strip-resume")).toBeVisible();
		await expect(page.getByTestId("run-strip-retry")).not.toBeVisible();
	});

	test("a live run shows neither Resume nor Retry run", async ({
		page,
		alertmanager,
		deliverWebhook,
		unique,
	}) => {
		const made = await fireIncident(page, alertmanager, deliverWebhook, {
			name: unique("RunRetryLive"),
			service: LIVE,
			session: "live",
		});
		const run = await waitForRun(
			page,
			made.id,
			(r) => r.status === "running",
			"the run to be running",
		);

		await visit(
			page,
			`/incidents/${made.id}/conversation?investigation=${run.id}`,
		);
		await expect(page.getByTestId("run-page")).toBeVisible();
		// Stop was moved from the run strip into the composer in #1101
		await expect(page.getByTestId("composer-stop")).toBeVisible();
		await expect(page.getByTestId("run-strip-resume")).not.toBeVisible();
		await expect(page.getByTestId("run-strip-retry")).not.toBeVisible();
	});

	test("a failed plain chat shows no Retry run", async ({ page, unique }) => {
		const made = await page.request.post("/api/incidents", {
			data: { title: unique("ChatFailed"), tags: ["chat"] },
		});
		expect(made.ok(), await made.text()).toBe(true);
		const { id } = (await made.json()) as { id: string };

		const started = await page.request.post(`/api/incidents/${id}/chat`, {
			data: { text: "What broke? fake-session:failure" },
		});
		expect(started.ok(), await started.text()).toBe(true);
		const { investigationId } = (await started.json()) as {
			investigationId: string;
		};

		await waitFor(async () => {
			const r = await page.request.get(`/api${threadPath(investigationId)}`);
			const run = (await r.json()) as {
				status: string;
				kind: string;
			};
			return run.kind === "chat" && run.status === "failed" ? run : undefined;
		}, "the chat to fail");

		await visit(
			page,
			`/incidents/${id}/conversation?investigation=${investigationId}`,
		);
		await expect(page.getByTestId("run-page")).toBeVisible();
		await expect(page.getByTestId("run-strip-label")).toContainText("Blocked");
		await expect(page.getByTestId("run-strip-retry")).not.toBeVisible();
	});
});
