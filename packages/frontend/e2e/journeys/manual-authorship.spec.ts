// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:incidents

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { hideQueryDevtools } from "./live-stream-fixtures";
import { investigateButton } from "./verb";

/**
 * J17 / C10 — manual authorship.
 *
 * An incident made through the API, with no alert behind it, and its
 * conversation's investigate gate.
 *
 * The harness precondition is stubbed at the route level, not through the
 * settings UI: it belongs to C6's gate, not to this journey, and there is no
 * settings write left to drive it through the API — a runnable harness is
 * detected from PATH, not configured (#337/#609).
 */
/** The shared gate's own words when `auto` resolves to nothing (#521). */
const NO_HARNESS_REASON =
	"the Claude Code CLI (claude) was not found on PATH — install the claude-code harness, or add an Anthropic API key in Settings → AI provider";

/**
 * The box's own Investigate button, docked under the incident's cards. It
 * shares its name with the band's button, so it is found by test id.
 */
function boxInvestigateButton(page: Page) {
	return investigateButton(page);
}

/** Hold the client gate open so a test can drive the server's refusal path. */
async function serveRunnableSelection(page: Page): Promise<void> {
	await page.route("**/api/settings/harnesses", async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({
				harnesses: [],
				selection: {
					runnable: true,
					harness: "claude-code",
					pinned: false,
					pinnedBy: null,
					blockedReason: null,
				},
			}),
		});
	});
}

test.describe("C10 — manual authorship without an alert source", () => {
	test.beforeEach(({ page }) => hideQueryDevtools(page));

	/**
	 * The server can still refuse a run the readiness gate reported as runnable —
	 * the gate reads settings, the run reaches the harness (#520, #531). Stub the
	 * client gate open and the investigate call refused, so the mismatch is
	 * reproducible without a real unrunnable harness, and assert the server's
	 * refusal reason actually renders — not just that the request 412s.
	 */
	test("surfaces the server's refusal reason when it refuses an investigation the client thinks is runnable", async ({
		page,
	}) => {
		await serveRunnableSelection(page);

		const refusalReason =
			"No coding agent found on PATH. Install one: OpenCode: npm i -g opencode-ai.";
		await page.route("**/api/incidents/*/investigate", async (route) => {
			await route.fulfill({
				status: 412,
				contentType: "application/json",
				body: JSON.stringify({
					defined: true,
					code: "PRECONDITION_FAILED",
					status: 412,
					message: refusalReason,
					data: { failure: "no-harness", reason: refusalReason },
				}),
			});
		});

		const created = await page.request.post("/api/incidents", {
			data: { title: `Refusal probe ${Date.now()}` },
		});
		expect(created.ok()).toBeTruthy();
		const incident: { id: string } = await created.json();

		await page.goto(`/incidents/${incident.id}/conversation`);
		await page.evaluate(() => {
			document.cookie = "prismalens-theme=light; path=/; max-age=31536000";
		});
		await page.reload();
		await expect(page.locator("html")).toHaveClass(/light/);

		// The client's own gate is open — this is the surface #531 fixes: a
		// server refusal the client didn't anticipate must not be a silent no-op.
		await expect(await boxInvestigateButton(page)).toBeEnabled({
			timeout: 15_000,
		});
		await (await boxInvestigateButton(page)).click();

		await expect(page.getByText(refusalReason).first()).toBeVisible({
			timeout: 15_000,
		});

		await page.evaluate(() => {
			document.cookie = "prismalens-theme=dark; path=/; max-age=31536000";
		});
		await page.reload();
		await expect(page.locator("html")).toHaveClass(/dark/);
		await expect(await boxInvestigateButton(page)).toBeEnabled({
			timeout: 15_000,
		});
		await (await boxInvestigateButton(page)).click();
		await expect(page.getByText(refusalReason).first()).toBeVisible({
			timeout: 15_000,
		});
	});

	/**
	 * The investigate gate, asserted without touching global state. Stubbing the
	 * settings response rather than clearing `activeProvider` keeps this
	 * independent of whatever the other tests have configured — and of whether
	 * this is a first run or a Playwright retry against the same database.
	 */
	test("offers no way to investigate while no harness is usable", async ({
		page,
	}) => {
		await page.route("**/api/settings/harnesses", async (route) => {
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					harnesses: [],
					selection: {
						runnable: false,
						harness: null,
						pinned: false,
						pinnedBy: null,
						blockedReason: NO_HARNESS_REASON,
					},
				}),
			});
		});

		const created = await page.request.post("/api/incidents", {
			data: { title: `Gate check ${Date.now()}` },
		});
		expect(created.ok()).toBeTruthy();
		const incident: { id: string } = await created.json();

		await page.goto(`/incidents/${incident.id}/conversation`);

		// The draft is the one way to start a run (#673); it is blocked, and the
		// gate's own words say why (#521).
		await expect(await boxInvestigateButton(page)).toBeDisabled();
		await expect(page.getByTestId("composer-blocked")).toContainText(
			NO_HARNESS_REASON,
		);
	});
});
