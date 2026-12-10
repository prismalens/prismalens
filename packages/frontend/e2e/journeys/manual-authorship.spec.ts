// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:incidents

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { createIncidentByHand } from "./by-hand";
import { hideQueryDevtools } from "./live-stream-fixtures";
import { investigateButton, pickAction } from "./verb";

/**
 * J17 / C10 — manual authorship.
 *
 * The journey a `pl up` user has when nothing is wired up yet: author an
 * incident by hand from `/incidents`, then investigate it from its detail
 * page. This is the first spec in the suite that drives a *write* path on the
 * incidents surface — `incidents.create` followed by `incidents.investigate`.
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

	test("creates an incident by hand and starts an investigation from it", async ({
		page,
	}) => {
		const title = `Checkout latency spike ${Date.now()}`;

		// 0. Precondition: the gate reports a runnable harness (#520).
		await serveRunnableSelection(page);

		// 1. Operations offers Log incident; Home with Incident on and /note authors one by hand.
		await page.goto("/incidents");
		await expect(
			page.getByTestId("page-header").getByTestId("create-incident-button"),
		).toBeVisible({ timeout: 15_000 });

		// 2. The note calls incidents.create and lands on the new incident.
		await createIncidentByHand(page, title, {
			description: "Authored by hand — no alert source is wired up.",
		});
		await expect(page.getByTestId("crumb-incident")).toHaveText(title);

		// A note from the composer lands in changes-timeline
		const note = "Authored by hand from the composer";
		await pickAction(page, "note");
		await page.getByTestId("composer-input").fill(note);
		await page.getByTestId("composer-send").click();
		await expect(page.getByTestId("changes-timeline")).toContainText(note);

		// 4. Start the investigation from the draft's box on Conversation, with a
		//    brief: the investigate call must accept an incident with zero alerts.
		const incId = new URL(page.url()).pathname.split("/").pop();
		await page.goto(`/incidents/${incId}/conversation?investigation=new`);
		const investigate = page.waitForRequest(
			(req) =>
				/\/api\/incidents\/[^/]+\/investigate$/.test(req.url()) &&
				req.method() === "POST",
		);
		await expect(await boxInvestigateButton(page)).toBeEnabled({
			timeout: 15_000,
		});
		await page
			.getByTestId("composer-input")
			.fill("Latency started after the 14:00 deploy.");
		await (await boxInvestigateButton(page)).click();
		expect((await investigate).postDataJSON()).toMatchObject({
			brief: "Latency started after the 14:00 deploy.",
		});

		// 5. An investigation exists and the app stays on the incident, now
		//    pointed at it — the Conversation URL carries `?investigation=<id>`
		//    rather than navigating away to a separate /investigations/:id route.
		await expect(page).toHaveURL(
			/\/incidents\/[0-9a-f-]{36}\/conversation\?investigation=[0-9a-f-]{36}$/,
			{ timeout: 20_000 },
		);
	});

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

		await page.goto(`/incidents/${incident.id}/conversation?investigation=new`);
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
	 * Design evidence for the frontend gate (AGENTS.md). Captures the changed
	 * surfaces in both themes plus the empty and error states, the same way
	 * #237's `single-origin.spec.ts` captures the artifact's.
	 */
	test("design evidence: both themes, the empty state, and the error state", async ({
		page,
	}) => {
		// New thread with Incident on, light.
		await page.goto("/new?incident=true&note=true&none=true");
		await page.evaluate(() => {
			document.cookie = "prismalens-theme=light; path=/; max-age=31536000";
		});
		await page.reload();
		await expect(page.locator("html")).toHaveClass(/light/);
		await expect(page.getByTestId("new-thread-page")).toBeVisible();

		// The same page, dark.
		await page.evaluate(() => {
			document.cookie = "prismalens-theme=dark; path=/; max-age=31536000";
		});
		await page.reload();
		await expect(page.locator("html")).toHaveClass(/dark/);
		await expect(page.getByTestId("new-thread-page")).toBeVisible();

		// The error state: a create the API refuses is reported under the box,
		// and the draft is left intact so it can be retried.
		await page.route("**/api/incidents", async (route) => {
			if (route.request().method() === "POST") {
				await route.fulfill({
					status: 500,
					contentType: "application/json",
					body: JSON.stringify({ message: "Internal server error" }),
				});
				return;
			}
			await route.fallback();
		});
		const box = page.getByTestId("composer-input");
		await box.fill("An incident the server refuses");
		await box.press("Enter");
		await expect(page.getByTestId("composer-refusal")).toBeVisible({
			timeout: 15_000,
		});
		await expect(box).toHaveText("An incident the server refuses");
		await page.unroute("**/api/incidents");

		// The empty state — what a fresh install sees. The seeded database has
		// incidents, so a future `from` filter is what makes the table empty
		// deterministically.
		const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
		await page.goto(`/incidents?view=all&from=${encodeURIComponent(tomorrow)}`);
		await expect(page.getByTestId("all-empty")).toBeVisible({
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

		await page.goto(`/incidents/${incident.id}/conversation?investigation=new`);

		// The draft is the one way to start a run (#673); it is blocked, and the
		// gate's own words say why (#521). The overview composer is also blocked.
		await expect(await boxInvestigateButton(page)).toBeDisabled();
		await expect(page.getByTestId("composer-blocked")).toContainText(
			NO_HARNESS_REASON,
		);
		await page.goto(`/incidents/${incident.id}`);
		await expect(await boxInvestigateButton(page)).toBeDisabled();
		await expect(page.getByTestId("composer-blocked")).toContainText(
			NO_HARNESS_REASON,
		);
	});

	test("cannot submit an incident with no title", async ({ page }) => {
		// The box restores the stack's saved new:home draft after its read lands, over the
		// fill below; a draft another test left would refill it (#1154).
		await page.request.delete("/api/drafts/new%3Ahome");
		await page.goto("/new?incident=true&note=true&none=true");
		await page.getByTestId("composer-input").fill("");
		const send = page.getByTestId("composer-send");
		await expect(send).toBeDisabled({ timeout: 15_000 });

		// Send stays disabled until the box holds real text, so the page cannot
		// POST an incident the API would reject.
		await page.getByTestId("composer-input").fill("   ");
		await expect(send).toBeDisabled();

		await page.getByTestId("composer-input").fill("Has a title now");
		await expect(send).toBeEnabled();
	});
});
