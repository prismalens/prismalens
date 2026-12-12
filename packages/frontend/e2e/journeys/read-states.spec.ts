// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { fireIncident, QUIET } from "../steps/product";

const reads = [
	"setup",
	"harnesses",
	"lastDelivery",
	"alertmanager",
	"prometheus",
] as const;
type Read = (typeof reads)[number];

const NO_SOURCE = "One setup step left: no alert source.";
const NO_CODE = "One setup step left: no code linked.";
const PROBLEM = "Setup progress did not load.";
const FIXTURE_TIME = "2026-09-23T00:00:00Z";

function identity(url: URL): Read | undefined {
	if (url.pathname === "/api/setup/status") return "setup";
	if (url.pathname === "/api/settings/harnesses") return "harnesses";
	if (url.pathname === "/api/webhooks/last-delivery") return "lastDelivery";
	if (url.pathname === "/api/integrations/connections") {
		const template = url.searchParams.get("templateId");
		if (template === "alertmanager" || template === "prometheus")
			return template;
	}
}

async function intercept(
	page: Page,
	options: { hold?: Read; fail?: Read; delivered?: boolean } = {},
) {
	const { hold, delivered = false } = options;
	let fail = options.fail;
	const seen: Read[] = [];
	const held: Read[] = [];
	const failed = new Set<Read>();
	const succeeded: Read[] = [];
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const responses = {
		setup: {
			steps: {
				aiProvider: true,
				codeLocation: !delivered,
				firstIncident: true,
			},
			currentStep: delivered ? "code_location" : "complete",
		},
		harnesses: {
			selection: {
				runnable: true,
				harness: "claude-code",
				pinned: false,
				pinnedBy: null,
				blockedReason: null,
			},
			harnesses: [
				{
					id: "claude-code",
					label: "Claude Code",
					binary: "claude-agent-acp",
					installed: true,
					tested: null,
					install: "",
					defaultModel: null,
					modelVia: "acp",
					loginHint: "",
					models: { source: "catalogue", asOf: FIXTURE_TIME, entries: [] },
					checked: {
						at: FIXTURE_TIME,
						outcome: "answers-acp",
						detail: "The agent answered.",
						servedModel: null,
						effort: null,
						images: false,
					},
				},
			],
			instances: [],
		},
		lastDelivery: delivered
			? { at: FIXTURE_TIME, received: 1, accepted: 1 }
			: null,
		alertmanager: [],
		prometheus: [],
	};
	await page.route(
		(url) => identity(url) !== undefined,
		async (route) => {
			const read = identity(new URL(route.request().url()));
			if (!read || route.request().method() !== "GET") return route.fallback();
			seen.push(read);
			if (read === hold) {
				held.push(read);
				await gate;
			}
			if (read === fail) {
				await route.fulfill({
					status: 400,
					json: {
						defined: false,
						code: "BAD_REQUEST",
						status: 400,
						message: "read fault",
					},
				});
				failed.add(read);
				return;
			}
			await route.fulfill({ json: responses[read] });
			succeeded.push(read);
		},
	);
	return {
		seen,
		held,
		failed,
		succeeded,
		release,
		setFailure: (read?: Read) => {
			fail = read;
		},
	};
}

function noSource(page: Page) {
	return page.getByText(/no alert source/i);
}

function setupRead(page: Page) {
	return page.getByTestId("inbox").locator('[data-behaviour="read"]');
}

function setupProblem(page: Page) {
	return page
		.getByTestId("inbox")
		.getByTestId("state-problem")
		.filter({ hasText: PROBLEM });
}

async function expectOtherReads(succeeded: Read[], target: Read) {
	await expect
		.poll(() => [...new Set(succeeded)].sort())
		.toEqual(reads.filter((read) => read !== target).sort());
}

for (const read of reads) {
	test.describe(read, () => {
		test("a pending read never claims no alert source @behaviour:read#precedence", async ({
			page,
		}) => {
			const requests = await intercept(page, { hold: read });
			try {
				await page.goto("/incidents");
				await expectOtherReads(requests.succeeded, read);
				await expect.poll(() => requests.held.slice()).toEqual([read]);
				const inbox = page.getByTestId("inbox");
				await expect(inbox).toBeVisible();
				await expect.soft(inbox).toHaveAttribute("aria-busy", "true");
				await expect(noSource(page)).toHaveCount(0);
			} finally {
				requests.release();
			}
		});

		test("a first failure shows a problem and never claims no alert source @behaviour:read#precedence @behaviour:read#first-failure", async ({
			page,
		}) => {
			const requests = await intercept(page, { fail: read });
			await page.goto("/incidents");
			await expectOtherReads(requests.succeeded, read);
			await expect.poll(() => [...requests.failed]).toEqual([read]);
			try {
				await expect(
					setupProblem(page).getByText(PROBLEM, { exact: true }),
				).toBeVisible();
			} finally {
				await expect(noSource(page)).toHaveCount(0);
			}
			await expect(setupRead(page)).toHaveAttribute("data-state", "failed");
			await expect(setupRead(page)).toHaveAttribute("data-failed", read);
			await expect(page.getByTestId("inbox-setup")).toHaveCount(0);
		});

		test("retry only requests the failed read @behaviour:read#retry", async ({
			page,
		}) => {
			const requests = await intercept(page, { fail: read });
			await page.goto("/incidents");
			await expectOtherReads(requests.succeeded, read);
			await expect.poll(() => [...requests.failed]).toEqual([read]);
			const problem = setupProblem(page);
			await expect(problem.getByText(PROBLEM, { exact: true })).toBeVisible();
			requests.setFailure();
			const before = requests.seen.length;
			await problem.getByRole("button", { name: "Retry", exact: true }).click();
			await expect(page.getByText(NO_SOURCE, { exact: true })).toBeVisible();
			expect(requests.seen.slice(before)).toEqual([read]);
		});
	});
}

test("loading delivery keeps the inbox busy until the read settles @behaviour:read#loading", async ({
	page,
}) => {
	const requests = await intercept(page, { hold: "lastDelivery" });
	try {
		await page.goto("/incidents");
		await expectOtherReads(requests.succeeded, "lastDelivery");
		await expect.poll(() => requests.held.slice()).toEqual(["lastDelivery"]);
		await expect(page.getByTestId("inbox")).toHaveAttribute(
			"aria-busy",
			"true",
		);
		await expect(setupRead(page)).toHaveCount(0);
		await expect(noSource(page)).toHaveCount(0);
	} finally {
		requests.release();
	}
	await expect
		.poll(() => requests.succeeded.includes("lastDelivery"))
		.toBe(true);
	await expect(page.getByTestId("inbox")).not.toHaveAttribute(
		"aria-busy",
		"true",
	);
	await expect(setupRead(page)).toHaveAttribute("data-state", "empty");
});

test("a true empty shows the add source link @behaviour:read#true-empty", async ({
	page,
}) => {
	const requests = await intercept(page);
	await page.goto("/incidents");
	await expect
		.poll(() => [...new Set(requests.succeeded)].sort())
		.toEqual([...reads].sort());
	const line = setupRead(page).getByTestId("setup-line");
	await expect(setupRead(page)).toHaveAttribute("data-state", "empty");
	await expect(line.getByText(NO_SOURCE, { exact: true })).toBeVisible();
	await expect(
		line.getByRole("link", { name: "Add a source", exact: true }),
	).toHaveAttribute("href", "/settings?tab=alert-intake");
});

async function verifyDeliveryRefetch(
	page: Page,
	cached: "empty" | "ready",
	deliver: () => Promise<unknown>,
) {
	const delivered = cached === "ready";
	const requests = await intercept(page, { delivered });
	await page.goto("/incidents");
	const line = page.getByTestId("inbox").getByTestId("setup-line");
	await expect(
		line.getByText(delivered ? NO_CODE : NO_SOURCE, { exact: true }),
	).toBeVisible();

	// An alert's change hint refetches delivery in the open inbox, preserving its query cache.
	requests.setFailure("lastDelivery");
	await deliver();
	await expect.poll(() => [...requests.failed]).toEqual(["lastDelivery"]);
	try {
		await expect(
			setupProblem(page).getByText(PROBLEM, { exact: true }),
		).toBeVisible();
	} finally {
		await expect(noSource(page)).toHaveCount(0);
	}
	await expect(setupRead(page)).toHaveAttribute("data-failed", "lastDelivery");
	await expect(setupRead(page)).toHaveAttribute(
		"data-state",
		delivered ? "ready" : "failed",
	);
	await expect(line.getByText(NO_CODE, { exact: true })).toHaveCount(
		delivered ? 1 : 0,
	);
	await expect(
		line.getByRole("link", { name: "Link code", exact: true }),
	).toHaveCount(delivered ? 1 : 0);
}

test("a delivery refetch failure replaces the cached empty claim with a problem @behaviour:read#cached-empty-refetch-failed", async ({
	page,
	alertmanager,
	deliverWebhook,
	unique,
}) => {
	await verifyDeliveryRefetch(page, "empty", () =>
		fireIncident(page, alertmanager, deliverWebhook, {
			name: unique("DeliveryRefetch"),
			service: QUIET,
			quiet: true,
		}),
	);
});

test("a delivery refetch failure preserves the link code step and shows a problem @behaviour:read#cached-data-refetch-failed", async ({
	page,
	alertmanager,
	deliverWebhook,
	unique,
}) => {
	await verifyDeliveryRefetch(page, "ready", () =>
		fireIncident(page, alertmanager, deliverWebhook, {
			name: unique("DeliveryRefetch"),
			service: QUIET,
			quiet: true,
		}),
	);
});
