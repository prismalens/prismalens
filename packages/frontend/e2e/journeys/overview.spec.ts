// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:incidents/run

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import {
	ensureService,
	LIVE,
	QUIET,
	sidewaysFaults,
	storedAlertCase,
	visit,
	waitForRun,
} from "../steps/product";

/** A full report: cited hypotheses, a stop and a lasting fix, so every part of the page has content. */
function richReport(report: Record<string, unknown>): Record<string, unknown> {
	return {
		...report,
		summary:
			"Book pages with many notes are slow on booklogr-api. The slowest 1% of requests take 2.4s instead of 0.5s, and it is getting worse. It began 18 minutes after deploy v1.42. Traced as booklogr_api_notes_endpoint_request_duration_seconds_bucket_p99_by_owner_and_region.",
		rootCause:
			"The notes endpoint loads every note for a book and sorts them in Python, not in the database. Response time grows with the number of notes, so books with many notes are slow.",
		rootCauseCategory: "code",
		culprit: {
			service: "booklogr-api",
			changeRef: "v1.42",
			mechanism: "in-memory sort",
		},
		hypotheses: [
			{
				statement: "v1.42 moved the notes sort into Python",
				status: "supported",
				evidence: [
					{
						observation:
							"Notes are loaded in full, then sorted in Python on every request",
						source: "read api/routes/books.py",
						direction: "supports",
						status: "verified",
						toolCallId: "toolu_01",
					},
					{
						observation:
							"Request time rises with notes per book; books under 20 notes are fine",
						source: "p99 by notes_count",
						direction: "supports",
						status: "verified",
						toolCallId: "toolu_01",
					},
				],
			},
		],
		ruledOut: [{ statement: "Database load", why: "CPU at 12%", evidence: [] }],
		coverage: {
			queried: ["git log", "code"],
			notQueried: ["prometheus"],
		},
		nextSteps: [
			{
				id: "00000000-0000-4000-8000-000000000001",
				kind: "stop-impact",
				title: "Roll back booklogr-api to v1.41",
				detail: "Undo deploy v1.42.",
				command:
					"kubectl rollout undo deployment/booklogr-api --to-revision=41",
				facts: [
					"Undoes deploy v1.42, 2 files, including books.py.",
					"v1.41 ran for 6 days with the slowest 1% at 0.5s.",
				],
				priority: "high",
				readOnly: false,
			},
			{
				id: "00000000-0000-4000-8000-000000000002",
				kind: "stop-impact",
				title: "Cap notes per page at 50",
				detail: "Limits the in-memory sort without a deploy.",
				command: "kubectl set env deployment/booklogr-api NOTES_PAGE_LIMIT=50",
				facts: ["No deploy needed."],
				priority: "medium",
				readOnly: false,
			},
			{
				id: "00000000-0000-4000-8000-000000000003",
				kind: "lasting",
				title: "Sort notes in SQL again",
				detail:
					"Order and page notes in the SQL query again, then add an index on notes(book_id, created_at).",
				priority: "medium",
			},
		],
	};
}

async function serveRichReport(page: Page, runId: string) {
	await page.route(
		new RegExp(`/api${threadPath(runId)}(\\?.*)?$`),
		async (route) => {
			const res = await route.fetch();
			const body = await res.json();
			if (body.report) body.report = richReport(body.report);
			await route.fulfill({ response: res, json: body });
		},
	);
}

// Its beforeEach empties the stack (Reset data), so it runs alone after the rest (#1154).
test.describe("An incident thread's page (#811)", {
	tag: "@reset-data",
}, () => {
	test.beforeEach(async ({ page, agents }) => {
		await page.request.post("/api/settings/danger/reset-data", {
			data: { confirmation: "RESET" },
		});
		await page.request.put("/api/settings/telemetry", {
			data: { choice: "off" },
		});
		agents.install(["claude-agent-acp"], "claude");
		await page.request.post("/api/settings/harness/check", {
			data: { id: "claude-code" },
		});
		await page.request.patch("/api/settings/harness", {
			data: { harness: "claude-code" },
		});
	});

	test("an incident with no run never scrolls the window at 1100, 1280 and 1440 px", async ({
		page,
		unique,
	}) => {
		test.setTimeout(90_000);
		const inc = await storedAlertCase(page, {
			name: unique("OverviewLayout"),
			service: LIVE,
			severity: "high",
			quiet: true,
		});
		await visit(page, `/incidents/${inc.id}/conversation`);

		await expect(page.getByTestId("draft-known")).toBeVisible();

		// Window never scrolls at 1100x760, 1280x800, 1440x900
		for (const size of [
			{ width: 1100, height: 760 },
			{ width: 1280, height: 800 },
			{ width: 1440, height: 900 },
		]) {
			await page.setViewportSize(size);
			await page.waitForTimeout(200);
			const scroll = await page.evaluate(() => ({
				h: document.documentElement.scrollHeight - window.innerHeight,
				w: document.documentElement.scrollWidth - window.innerWidth,
			}));
			expect(scroll, `never scrolls at ${size.width}x${size.height}`).toEqual({
				h: 0,
				w: 0,
			});
		}
	});

	test("an incident thread's report: a citation opens its step, its details open the panel's Incident tab, live and failed runs", async ({
		page,
		unique,
	}) => {
		test.setTimeout(90_000);
		const inc = await storedAlertCase(page, {
			name: unique("WhyCard"),
			service: LIVE,
			severity: "high",
			session: "success",
		});
		const failedInc = await storedAlertCase(page, {
			name: unique("WhyFailed"),
			service: LIVE,
			severity: "high",
			// `failure`'s rejected key is a provider stop, Blocked, with no Retry (#1101).
			session: "not-signed-in",
		});
		const liveInc = await storedAlertCase(page, {
			name: unique("WhyLive"),
			service: LIVE,
			severity: "medium",
			session: "live",
		});

		const run = await waitForRun(
			page,
			inc.id,
			(r) => r.status === "completed",
			"ready",
		);
		await waitForRun(
			page,
			failedInc.id,
			(r) => r.status === "failed",
			"failed",
		);
		await waitForRun(page, liveInc.id, (r) => r.status === "running", "live");

		await serveRichReport(page, run.id);
		await page.setViewportSize({ width: 1440, height: 900 });

		// With no run in the URL the latest report run opens, its report in the transcript (#1101).
		await visit(page, `/incidents/${inc.id}/conversation`);
		const report = page.getByTestId("transcript-report");
		await expect(report.getByTestId("report-stop")).toBeVisible();
		await expect(report.getByTestId("report-lasting")).not.toContainText(
			"None named yet",
		);

		// 1. A citation in the hypotheses opens its step in the transcript.
		await page.getByTestId("hypotheses-cite").first().click();
		const step = page.locator('[data-testid="step"][data-step="1"]');
		await expect(step).toBeInViewport();
		await expect(step.getByTestId("step-toggle")).toBeFocused();

		// 2. The evidence and details open in the Incident tab beside it.
		await report.getByTestId("transcript-report-details").click();
		await expect(page).toHaveURL(/panel=summary/);
		await expect(page.getByTestId("run-details-summary")).toBeVisible();

		// 3. A live run reads as working in the strip and has no report yet.
		await visit(page, `/incidents/${liveInc.id}/conversation`);
		await expect(page.getByTestId("run-strip-label")).toContainText(
			"investigating",
		);
		await expect(page.getByTestId("transcript-report")).toHaveCount(0);

		// 4. A failed run offers Retry in the strip.
		await visit(page, `/incidents/${failedInc.id}/conversation`);
		await expect(page.getByTestId("run-strip-retry")).toBeVisible();
		await expect(page.getByTestId("transcript-report")).toHaveCount(0);
	});

	test("service page: metric edit updates config.metric", async ({
		page,
		unique,
	}) => {
		test.setTimeout(60_000);
		const svcName = unique("metric-svc");
		const svcId = await ensureService(page, {
			name: svcName,
			displayName: "Metric Test Service",
		});

		let savedConfig: Record<string, unknown> | null = null;
		const connId = "c0000000-0000-4000-8000-000000000001";

		await page.route(
			new RegExp(`/api/integrations/service/${svcId}(\\?.*)?$`),
			(route) =>
				route.fulfill({
					json: [
						{
							connectionId: connId,
							connectionName: "Prometheus Main",
							templateId: "prometheus",
							templateName: "Prometheus",
							category: "observability",
							status: "ACTIVE",
							isGlobal: true,
							hasOverride: !!savedConfig,
							overrideId: savedConfig
								? "o0000000-0000-4000-8000-000000000001"
								: undefined,
							globalConfig: null,
							serviceConfig: savedConfig,
							effectiveConfig: savedConfig,
						},
					],
				}),
		);

		await page.route(
			/\/api\/integrations\/service-integrations/,
			async (route) => {
				const body = route.request().postDataJSON() as {
					config?: Record<string, unknown>;
				};
				savedConfig = body.config ?? null;
				await route.fulfill({
					json: {
						id: "o0000000-0000-4000-8000-000000000001",
						serviceId: svcId,
						connectionId: connId,
						config: savedConfig,
					},
				});
			},
		);

		await visit(page, `/services/${svcId}`);

		// Map the connection, then edit its impact metric in place (#848)
		await page.getByTestId("mapping-add").click();
		const editBtn = page.getByRole("button", {
			name: "Edit the mapping of Prometheus Main",
		});
		await expect(editBtn).toBeVisible();
		await editBtn.click();

		const metricInput = page.getByTestId("service-metric-input");
		await expect(metricInput).toBeVisible();
		await metricInput.fill("http_requests_total");
		await page.getByRole("button", { name: "Save" }).click();

		await expect
			.poll(() => savedConfig)
			.toEqual({ metric: "http_requests_total" });
	});

	test.describe("on a phone (#848, OBJ-011, OBJ-012)", () => {
		test.use({
			viewport: { width: 390, height: 844 },
			hasTouch: true,
			isMobile: true,
		});

		test("the incident header and the area strip keep every 48 px target on screen at 320, 360 and 390 px", async ({
			page,
			unique,
		}) => {
			test.setTimeout(90_000);
			const inc = await storedAlertCase(page, {
				name: unique("PaymentsCheckoutLatencyBudgetBurnHighEuWest1"),
				service: LIVE,
				severity: "critical",
				session: "success",
			});
			await waitForRun(page, inc.id, (r) => r.status === "completed", "ready");
			const header = ["incident-back", "crumb-incident", "header-more"];
			for (const width of [320, 360, 390]) {
				await page.setViewportSize({ width, height: 844 });
				for (const [path, required] of [
					[`/incidents/${inc.id}/conversation`, [...header, "panel-toggle"]],
				] as const) {
					await visit(page, path);
					for (const id of required)
						await expect(
							page.getByTestId(id),
							`${id} at ${width}`,
						).toBeVisible();
					expect(
						await toolbarFaults(page, "incident-header", required),
						`${path} at ${width}`,
					).toEqual([]);
					expect(
						await toolbarFaults(page, "topbar"),
						`${path} at ${width}`,
					).toEqual([]);
				}
			}
		});

		test("no incident page is wider than the screen at 320, 360 and 390 px (0.5.3 walk W11)", async ({
			page,
			unique,
		}) => {
			test.setTimeout(120_000);
			const inc = await storedAlertCase(page, {
				name: unique("PaymentsCheckoutLatencyBudgetBurnHighEuWest1"),
				service: LIVE,
				severity: "critical",
				session: "success",
			});
			const run = await waitForRun(
				page,
				inc.id,
				(r) => r.status === "completed",
				"ready",
			);
			await serveRichReport(page, run.id);
			for (const width of [320, 360, 390]) {
				await page.setViewportSize({ width, height: 844 });
				await visit(page, `/incidents/${inc.id}/conversation`);
				await expect(page.getByTestId("run-strip")).toBeVisible();
				expect
					.soft(await sidewaysFaults(page), `conversation at ${width}`)
					.toEqual([]);
				await page.getByTestId("panel-toggle").click();
				// One panel (#1024): Incident holds Summary and Context, Changes holds Files and the diff.
				for (const [tab, toggle, shown] of [
					["kind", null, "run-details-summary"],
					["changes", "run-details-tab-files", "run-details-files"],
					["changes", "run-details-tab-changes", "run-details-changes"],
					["thread", null, "panel-body"],
					["kind", null, "run-details-context"],
				] as const) {
					await page.getByTestId(`panel-tab-${tab}`).click();
					if (toggle) await page.getByTestId(toggle).click();
					await expect(page.getByTestId(shown)).toBeVisible();
					expect
						.soft(await sidewaysFaults(page), `details ${shown} at ${width}`)
						.toEqual([]);
				}
			}
		});

		test("a warning the phone strip hides marks the header's ⋯ (0.5.3 walk W11)", async ({
			page,
			unique,
		}) => {
			test.setTimeout(90_000);
			// The fake agent never calls PrismaLens's tools, so its run warns "Ran without PrismaLens tools".
			const inc = await storedAlertCase(page, {
				name: unique("ToolsWarn"),
				service: LIVE,
				severity: "critical",
				session: "success",
			});
			await waitForRun(page, inc.id, (r) => r.status === "completed", "ready");
			await visit(page, `/incidents/${inc.id}/conversation`);
			// The details' warnings ride on the header's ⋯ while the panel is shut (#1176 F1).
			const more = page.getByTestId("header-more");
			await expect(page.getByTestId("run-strip-tools")).toBeHidden();
			await expect(page.getByTestId("details-warn")).toBeVisible();
			await expect(more).toHaveAttribute(
				"aria-label",
				/Could not read alerts or metrics/,
			);
			await page.setViewportSize({ width: 1280, height: 800 });
			await expect(page.getByTestId("run-strip-tools")).toBeVisible();
			await expect(page.getByTestId("details-warn")).toHaveCount(0);
		});

		test("the run details sheet's tabs sit above the run strip at 320, 360 and 390 px (0.5.3 walk W11)", async ({
			page,
			unique,
		}) => {
			test.setTimeout(90_000);
			const inc = await storedAlertCase(page, {
				name: unique("EvidenceSheet"),
				service: LIVE,
				severity: "critical",
				session: "success",
			});
			await waitForRun(page, inc.id, (r) => r.status === "completed", "ready");
			for (const width of [320, 360, 390]) {
				await page.setViewportSize({ width, height: 844 });
				await visit(page, `/incidents/${inc.id}/conversation`);
				await page.getByTestId("panel-toggle").click();
				await page.getByTestId("panel-tab-kind").click();
				await expect(page.getByTestId("run-details-summary")).toBeVisible();
				const covered = await page.evaluate(() => {
					const strip = Array.from(
						document.querySelectorAll('[data-testid="run-strip"] *'),
					)
						.filter((el) => el.checkVisibility({ visibilityProperty: true }))
						.map((el) => el.getBoundingClientRect());
					return Array.from(
						document.querySelectorAll<HTMLElement>(
							'[data-testid^="panel-tab-"]',
						),
					).flatMap((tab) => {
						const t = tab.getBoundingClientRect();
						if (t.right <= 0 || t.left >= window.innerWidth) return [];
						// The tab row scrolls sideways; a tab scrolled past its edge is not covered.
						const row = tab
							.closest('[role="tablist"]')
							?.getBoundingClientRect();
						const mid = t.left + t.width / 2;
						if (row && (mid < row.left || mid > row.right)) return [];
						const hit = document.elementFromPoint(
							t.left + t.width / 2,
							t.top + t.height / 2,
						);
						const under = strip.some(
							(s) =>
								s.width > 0 &&
								s.left < t.right &&
								s.right > t.left &&
								s.top < t.bottom &&
								s.bottom > t.top,
						);
						return !hit || !tab.contains(hit) || under
							? [tab.dataset.testid]
							: [];
					});
				});
				expect.soft(covered, `tabs under the strip at ${width}`).toEqual([]);
			}
		});
	});
});

/** Overflow, a required control missing or hidden, and every link or button whose tap
 *  area is under 48x48 once its clipping ancestors cut it, or off screen. */
async function toolbarFaults(
	page: Page,
	testId: string,
	required: readonly string[] = [],
): Promise<string[]> {
	return page.getByTestId(testId).evaluate((bar, required) => {
		const faults: string[] = [];
		if (bar.scrollWidth > bar.clientWidth)
			faults.push(`overflow ${bar.scrollWidth} > ${bar.clientWidth}`);
		for (const id of required) {
			const el = bar.querySelector<HTMLElement>(`[data-testid="${id}"]`);
			if (!el) faults.push(`${id} missing`);
			else if (!el.checkVisibility({ visibilityProperty: true }))
				faults.push(`${id} hidden`);
		}
		for (const el of Array.from(
			bar.querySelectorAll<HTMLElement>("a, button"),
		)) {
			const box = el.getBoundingClientRect();
			// What a finger hits: the box, widened by a centred ::after tap area (tokens.css, #848).
			const a = getComputedStyle(el, "::after");
			const on = a.content !== "none" && a.position === "absolute";
			const w = Math.max(box.width, on ? Number.parseFloat(a.width) || 0 : 0);
			const h = Math.max(box.height, on ? Number.parseFloat(a.height) || 0 : 0);
			const cx = box.left + box.width / 2;
			const cy = box.top + box.height / 2;
			let [left, right, top, bottom] = [
				cx - w / 2,
				cx + w / 2,
				cy - h / 2,
				cy + h / 2,
			];
			const id =
				el.dataset.testid ?? el.getAttribute("aria-label") ?? el.tagName;
			if (box.width === 0 && !required.includes(id)) continue;
			for (
				let p = el.parentElement;
				p && p !== bar.parentElement;
				p = p.parentElement
			) {
				if (getComputedStyle(p).overflowX === "visible") continue;
				const r = p.getBoundingClientRect();
				left = Math.max(left, r.left);
				right = Math.min(right, r.right);
				top = Math.max(top, r.top);
				bottom = Math.min(bottom, r.bottom);
			}
			if (right - left < 47.5 || bottom - top < 47.5)
				faults.push(
					`${id} ${Math.round(right - left)}x${Math.round(bottom - top)}`,
				);
			if (box.left < 0 || box.right > document.documentElement.clientWidth)
				faults.push(`${id} off screen`);
		}
		return faults;
	}, required);
}
