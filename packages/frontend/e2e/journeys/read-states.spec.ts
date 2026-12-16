// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { fireIncident, QUIET } from "../steps/product";

const reads = ["setup", "harnesses"] as const;
type Read = (typeof reads)[number];

const NO_CODE = "One setup step left: no code linked.";
const PROBLEM = "Setup progress did not load.";
const FIXTURE_TIME = "2026-09-23T00:00:00Z";

function identity(url: URL): Read | undefined {
	if (url.pathname === "/api/setup/status") return "setup";
	if (url.pathname === "/api/settings/harnesses") return "harnesses";
}

async function intercept(
	page: Page,
	options: { hold?: Read; fail?: Read; linked?: boolean } = {},
) {
	const { hold, linked = false } = options;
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
				codeLocation: linked,
				firstIncident: true,
			},
			currentStep: linked ? "complete" : "code_location",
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

function noCode(page: Page) {
	return page.getByText(/no code linked/i);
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
		test("a pending read never claims no code linked @behaviour:read#precedence", async ({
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
				await expect(noCode(page)).toHaveCount(0);
			} finally {
				requests.release();
			}
		});

		test("a first failure shows a problem and never claims no code linked @behaviour:read#precedence @behaviour:read#first-failure", async ({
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
				await expect(noCode(page)).toHaveCount(0);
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
			await expect(page.getByText(NO_CODE, { exact: true })).toBeVisible();
			expect(requests.seen.slice(before)).toEqual([read]);
		});
	});
}

test("loading setup keeps the inbox busy until the read settles @behaviour:read#loading", async ({
	page,
}) => {
	const requests = await intercept(page, { hold: "setup" });
	try {
		await page.goto("/incidents");
		await expectOtherReads(requests.succeeded, "setup");
		await expect.poll(() => requests.held.slice()).toEqual(["setup"]);
		await expect(page.getByTestId("inbox")).toHaveAttribute(
			"aria-busy",
			"true",
		);
		await expect(setupRead(page)).toHaveCount(0);
		await expect(noCode(page)).toHaveCount(0);
	} finally {
		requests.release();
	}
	await expect.poll(() => requests.succeeded.includes("setup")).toBe(true);
	await expect(page.getByTestId("inbox")).not.toHaveAttribute(
		"aria-busy",
		"true",
	);
	await expect(setupRead(page)).toHaveAttribute("data-state", "empty");
});

test("a true empty shows the link to services @behaviour:read#true-empty", async ({
	page,
}) => {
	const requests = await intercept(page);
	await page.goto("/incidents");
	await expect
		.poll(() => [...new Set(requests.succeeded)].sort())
		.toEqual([...reads].sort());
	const line = setupRead(page).getByTestId("setup-line");
	await expect(setupRead(page)).toHaveAttribute("data-state", "empty");
	await expect(line.getByText(NO_CODE, { exact: true })).toBeVisible();
	await expect(
		line.getByRole("link", { name: "Link code", exact: true }),
	).toHaveAttribute("href", "/services");
});

async function verifySetupRefetch(
	page: Page,
	cached: "empty" | "ready",
	deliver: () => Promise<unknown>,
) {
	const linked = cached === "ready";
	const requests = await intercept(page, { linked });
	await page.goto("/incidents");
	const line = page.getByTestId("inbox").getByTestId("setup-line");
	await expect(setupRead(page)).toHaveAttribute("data-state", cached);
	await expect(line.getByText(NO_CODE, { exact: true })).toHaveCount(
		linked ? 0 : 1,
	);

	// An alert's change hint refetches setup in the open inbox, preserving its query cache.
	requests.setFailure("setup");
	await deliver();
	await expect.poll(() => [...requests.failed]).toEqual(["setup"]);
	try {
		await expect(
			setupProblem(page).getByText(PROBLEM, { exact: true }),
		).toBeVisible();
	} finally {
		await expect(noCode(page)).toHaveCount(0);
	}
	await expect(setupRead(page)).toHaveAttribute("data-failed", "setup");
	await expect(setupRead(page)).toHaveAttribute(
		"data-state",
		linked ? "ready" : "failed",
	);

	await expect(
		line.getByRole("link", { name: "Link code", exact: true }),
	).toHaveCount(0);
}

test("a setup refetch failure replaces the cached empty claim with a problem @behaviour:read#cached-empty-refetch-failed", async ({
	page,
	alertmanager,
	deliverWebhook,
	unique,
}) => {
	await verifySetupRefetch(page, "empty", () =>
		fireIncident(page, alertmanager, deliverWebhook, {
			name: unique("DeliveryRefetch"),
			service: QUIET,
			quiet: true,
		}),
	);
});

test("a setup refetch failure preserves completed setup and shows a problem @behaviour:read#cached-data-refetch-failed", async ({
	page,
	alertmanager,
	deliverWebhook,
	unique,
}) => {
	await verifySetupRefetch(page, "ready", () =>
		fireIncident(page, alertmanager, deliverWebhook, {
			name: unique("DeliveryRefetch"),
			service: QUIET,
			quiet: true,
		}),
	);
});
