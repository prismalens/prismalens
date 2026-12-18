// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:incidents/run

import { resolveTheme } from "@pierre/diffs";
import { expect, type Page } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { DIFF_THEMES } from "../../src/components/thread/diff/diff-themes";
import { test } from "../steps/fixtures";
import { sidewaysFaults } from "../steps/product";
import {
	hideQueryDevtools,
	INVESTIGATION_ID,
	RUN_ID,
	serveChat,
	serveEventsHistory,
	serveInvestigationAs,
} from "./live-stream-fixtures";

const INCIDENT_ID = "b0111111-1111-4111-8111-111111111111";
const SHA = "a".repeat(40);

const workspace = {
	layout: "single" as const,
	cwd: "/work/repo",
	repos: [
		{
			name: "repo",
			dir: "/work/repo",
			sourceKind: "folder" as const,
			url: "/src/repo",
			subPath: null,
			connectionId: null,
			head: SHA,
			branch: "main",
			services: [],
		},
	],
};

function buildContent(lineCount = 2000): string {
	const words =
		"alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega ";
	const padding = words.repeat(5).slice(0, 200);
	const lines: string[] = [];
	for (let i = 1; i <= lineCount; i++) {
		lines.push(`// line ${i} ${padding}`);
	}
	return lines.join("\n");
}

function makeTwoReadEvents(): CanonicalEvent[] {
	const base = (seq: number) => ({
		runId: RUN_ID,
		branchId: "main",
		path: [] as string[],
		seq,
		ts: new Date(1700000000000 + seq * 1000).toISOString(),
	});

	return [
		{
			kind: "agent_step",
			...base(1),
			label: "agent",
			text: "Reading file at line 20",
			toolCalls: [
				{
					toolCallId: "read-1",
					name: "read_file",
					args: { path: "repo/src/long.ts", offset: 20 },
				},
			],
		},
		{
			kind: "tool_result",
			...base(2),
			label: null,
			result: {
				toolCallId: "read-1",
				name: "read_file",
				toolCategory: "file",
				ok: true,
				source: "read_file(repo/src/long.ts)",
				preview: "read lines around 20",
			},
		},
		{
			kind: "agent_step",
			...base(3),
			label: "agent",
			text: "Reading file at line 1500",
			toolCalls: [
				{
					toolCallId: "read-2",
					name: "read_file",
					args: { path: "repo/src/long.ts", offset: 1500 },
				},
			],
		},
		{
			kind: "tool_result",
			...base(4),
			label: null,
			result: {
				toolCallId: "read-2",
				name: "read_file",
				toolCategory: "file",
				ok: true,
				source: "read_file(repo/src/long.ts)",
				preview: "read lines around 1500",
			},
		},
	];
}

/** A report whose one piece of evidence cites the file the run read. */
const CITING = {
	summary: "The long file is slow.",
	rootCause: "Line 20 of src/long.ts loops.",
	rootCauseCategory: "code",
	hypotheses: [
		{
			statement: "Line 20 loops",
			status: "supported",
			evidence: [
				{
					observation: "The loop at line 20 never exits early",
					source: "repo/src/long.ts:20",
					direction: "supports",
					status: "verified",
					toolCallId: "read-1",
				},
				{
					observation: "Line 1500 is never reached",
					source: "read_file output",
					direction: "supports",
					status: "verified",
					toolCallId: "read-2",
				},
			],
		},
	],
	ruledOut: [],
	coverage: { queried: ["code"], notQueried: [] },
	nextSteps: [],
};

async function setupPage(
	page: Page,
	report: object | null = null,
	content = buildContent(2000),
) {
	await hideQueryDevtools(page);

	await serveInvestigationAs(page, INVESTIGATION_ID, {
		status: "completed",
		report,
		workspace,
	});

	// A report event ends the transcript with the report and its hypotheses card.
	const ended = report
		? ({
				kind: "report",
				runId: RUN_ID,
				seq: 5,
				ts: new Date(1700000005000).toISOString(),
				report,
			} as CanonicalEvent)
		: null;
	await serveEventsHistory(page, INVESTIGATION_ID, [
		...makeTwoReadEvents(),
		...(ended ? [ended] : []),
	]);

	await page.route(
		(url) => url.pathname === `/api${threadPath(INVESTIGATION_ID)}/blob`,
		async (route) => {
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					state: "ok",
					repo: "repo",
					sha: SHA,
					path: "src/long.ts",
					kind: "file",
					size: content.length,
					oid: "b".repeat(40),
					content,
					omitted: null,
				}),
			});
		},
	);
}

/** The ⋯ remounts when the run loads and its thread section joins, dropping an earlier open; the details toggle marks that load. */
async function openPhoneDetails(page: Page) {
	await expect(page.getByTestId("panel-toggle")).toBeVisible({
		timeout: 15_000,
	});
	await page.getByTestId("header-more").click();
	await page.getByTestId("menu-details").click();
	await expect(page.getByTestId("run-details")).toBeVisible();
}

/** Every colour a theme can give a token, as computed CSS `rgb(r, g, b)`. */
async function palette(name: string): Promise<Set<string>> {
	const theme = await resolveTheme(name);
	const hex = [theme.fg, ...theme.settings.map((r) => r.settings?.foreground)];
	return new Set(
		hex
			.filter((h): h is string => typeof h === "string")
			.map((h) => {
				const n = Number.parseInt(h.slice(1, 7), 16);
				return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
			}),
	);
}

// The file view highlights in the shared worker pool, which draws with the pool's theme, not the
// view's: this reads the colours the pool painted, not the configuration (#1238).
/** A small TypeScript file, under the 256 KiB plain-text cut, so the pool's worker highlights it; line 20 holds keywords, a string and a number. */
const TS_FIXTURE = Array.from({ length: 40 }, (_, i) =>
	i === 19
		? 'export const limit = Number.parseInt(process.env.LIMIT ?? "50", 10);'
		: `const value${i + 1} = compute("step", ${i + 1});`,
).join("\n");

/** Opens the cited TypeScript file in `mode`; the worker must highlight it, in the theme's palette, with colours pierre's lacks. */
async function openReadThread(page: Page, contents = buildContent()) {
	await hideQueryDevtools(page);
	await page.addInitScript(() =>
		localStorage.setItem("pl.transcriptView", "full"),
	);
	await serveChat(page, makeTwoReadEvents(), () => ({ workspace }));
	const api = `/api${threadPath(INVESTIGATION_ID)}`;
	await page.route(
		(url) => url.pathname === `${api}/changes`,
		(route) =>
			route.fulfill({
				json: {
					repos: [
						{
							state: "ok",
							repo: "repo",
							base: SHA,
							branch: "main",
							files: [],
							additions: 0,
							deletions: 0,
							patch: "",
							omitted: null,
							truncated: false,
							scoped: {
								interrupted: [],
								scope: "all",
								from: SHA,
								to: SHA,
								turn: null,
								live: false,
							},
						},
					],
					turns: [],
				},
			}),
	);
	await page.route(
		(url) => url.pathname === `${api}/changes/file`,
		(route) => route.fulfill({ json: { state: "ok", contents } }),
	);
	await page.goto(threadPath(INVESTIGATION_ID));
}

async function expectPooledPalette(
	page: Page,
	baseURL: string | undefined,
	mode: "light" | "dark",
) {
	await page.context().addCookies([
		{
			name: "prismalens-theme",
			value: mode,
			url: `${new URL(baseURL ?? "http://localhost").origin}/`,
		},
	]);
	await page.setViewportSize({ width: 1280, height: 800 });
	// Records what the page asks its workers to render, so the test knows the worker drew the file.
	await page.addInitScript(() => {
		const sent: string[] = [];
		(window as unknown as { workerRequests: string[] }).workerRequests = sent;
		const post = Worker.prototype.postMessage as (
			this: Worker,
			...args: unknown[]
		) => void;
		Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
			const msg = args[0] as { type?: string } | null;
			if (typeof msg?.type === "string") sent.push(msg.type);
			post.apply(this, args);
		} as Worker["postMessage"];
	});
	await openReadThread(page, TS_FIXTURE);
	const step1 = page.locator('[data-testid="step"][data-step="1"]');
	await expect(step1).toBeVisible({ timeout: 15_000 });
	const body = step1.getByTestId("step-body");
	if (!(await body.isVisible())) await step1.getByTestId("step-toggle").click();
	await page.locator("#open-step-1").click();
	const code = page.getByTestId("file-view-code");
	await expect(code).toBeVisible();
	const line = code.locator('[data-line="20"]');
	await expect(line).toBeInViewport({ timeout: 5000 });
	const ours = await palette(DIFF_THEMES[mode]);
	const pierre = await palette(`pierre-${mode}`);
	// Highlighting lands after the plain first paint, so poll until the worker's tokens arrive.
	await expect
		.poll(async () => {
			const painted = await line.evaluate((el) =>
				[...el.querySelectorAll("span")]
					.filter((s) => s.children.length === 0 && s.textContent?.trim())
					.map((s) => getComputedStyle(s).color),
			);
			const sent = await page.evaluate(
				() =>
					(window as unknown as { workerRequests: string[] }).workerRequests,
			);
			return {
				workerRendered: sent.includes("file"),
				highlighted: new Set(painted).size >= 3,
				foreign: painted.filter((c) => !ours.has(c)),
				ours: painted.some((c) => !pierre.has(c)),
			};
		})
		.toEqual({
			workerRendered: true,
			highlighted: true,
			foreign: [],
			ours: true,
		});
}

test("the pooled file view paints its tokens in prismalens-light (#1238)", async ({
	page,
	baseURL,
}) => {
	await expectPooledPalette(page, baseURL, "light");
});

test("the pooled file view paints its tokens in prismalens-dark (#1238)", async ({
	page,
	baseURL,
}) => {
	await expectPooledPalette(page, baseURL, "dark");
});

test.describe("Evidence file view resize (#874)", () => {
	test("Desktop (1280x800): cited line in view after details panel width change", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1280, height: 800 });
		await openReadThread(page);

		const step1 = page.locator('[data-testid="step"][data-step="1"]');
		await expect(step1).toBeVisible({ timeout: 15_000 });

		const step1Body = step1.getByTestId("step-body");
		if (!(await step1Body.isVisible())) {
			await step1.getByTestId("step-toggle").click();
		}
		await expect(step1Body).toBeVisible();

		await page.locator("#open-step-1").click();

		const details = page.getByTestId("thread-panel");
		await expect(details).toBeVisible();
		await expect(page.getByTestId("file-view")).toBeVisible();

		await expect(page).toHaveURL(/[?&]line=20(?:&|$)/);

		const line20 = page.locator('[data-line="20"]');
		await expect(line20).toBeInViewport({ timeout: 5000 });

		// Widen the panel the way a reader does: its separator, by keyboard (#973).
		await page.getByTestId("panel-right-separator").focus();
		for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowLeft");
		await page.waitForTimeout(500);

		// Step 2 opens from the transcript beside the panel: the same code view, its heights cached at the old width.
		const step2 = page.locator('[data-testid="step"][data-step="2"]');
		await expect(step2).toBeVisible();

		const step2Body = step2.getByTestId("step-body");
		if (!(await step2Body.isVisible())) {
			await step2.getByTestId("step-toggle").click();
		}
		await expect(step2Body).toBeVisible();

		await page.locator("#open-step-2").click();

		await expect(page).toHaveURL(/[?&]line=1500(?:&|$)/);
		const line1500 = page.locator('[data-line="1500"]');
		await expect(line1500).toBeInViewport({ timeout: 5000 });
	});

	test("Phone: cited line in view after viewport resize", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await openReadThread(page);

		const step1 = page.locator('[data-testid="step"][data-step="1"]');
		await expect(step1).toBeVisible({ timeout: 15_000 });

		const step1Body = step1.getByTestId("step-body");
		if (!(await step1Body.isVisible())) {
			await step1.getByTestId("step-toggle").click();
		}
		await expect(step1Body).toBeVisible();

		await page.locator("#open-step-1").click();

		await expect(page.getByTestId("file-view")).toBeVisible();

		await expect(page).toHaveURL(/[?&]line=20(?:&|$)/);

		const line20 = page.locator('[data-line="20"]');
		await expect(line20).toBeInViewport({ timeout: 5000 });

		await page.setViewportSize({ width: 740, height: 844 });
		await page.waitForTimeout(500);

		await page.goBack();
		await expect(page.getByTestId("file-view")).toBeHidden();
		const step2 = page.locator('[data-testid="step"][data-step="2"]');
		await expect(step2).toBeVisible();

		const step2Body = step2.getByTestId("step-body");
		if (!(await step2Body.isVisible())) {
			await step2.getByTestId("step-toggle").click();
		}
		await expect(step2Body).toBeVisible();

		await page.locator("#open-step-2").click();

		await expect(page).toHaveURL(/[?&]line=1500(?:&|$)/);
		const line1500 = page.locator('[data-line="1500"]');
		await expect(line1500).toBeInViewport({ timeout: 5000 });
	});

	test.describe("on a phone, Run details is a sheet (0.5.3 walk W11)", () => {
		test.beforeEach(async ({ page }) => {
			await page.setViewportSize({ width: 390, height: 844 });
			await setupPage(page, CITING);
			await page.goto(
				`/incidents/${INCIDENT_ID}/conversation?thread=${INVESTIGATION_ID}`,
			);
			await openPhoneDetails(page);
		});

		test("Back from a file cited in Summary returns to the citation, inside the sheet", async ({
			page,
		}) => {
			await page.getByTestId("panel-tab-kind").click();
			await page.getByTestId("detail-file").first().click();
			await expect(page.getByTestId("evidence-file")).toBeVisible();
			await page.getByTestId("evidence-file-back").click();
			await expect(page.getByTestId("evidence-file")).toBeHidden();
			await expect(page.getByTestId("run-details-summary")).toBeVisible();
			await expect(page.getByTestId("detail-file").first()).toBeFocused();
		});

		test("Back from a file opened in Steps returns to the steps, inside the sheet", async ({
			page,
		}) => {
			await page.getByTestId("panel-tab-thread").click();
			await page.locator('[data-testid="steps-row"][data-step="1"]').click();
			await expect(page.getByTestId("evidence-file")).toBeVisible();
			await page.getByTestId("evidence-file-back").click();
			await expect(page.getByTestId("evidence-file")).toBeHidden();
			await expect(page.getByTestId("run-details-steps")).toBeVisible();
			await expect(page.locator("#steps-row-1")).toBeFocused();
		});

		test("a step link in the sheet lifts it and shows the step", async ({
			page,
		}) => {
			await page.getByTestId("panel-tab-kind").click();
			await page.getByTestId("detail-step").first().click();
			await expect(page.getByTestId("run-details")).toBeHidden();
			await expect(
				page.locator('[data-testid="step"][data-step="1"]'),
			).toBeInViewport();
			await expect(
				page
					.locator('[data-testid="step"][data-step="1"]')
					.getByTestId("step-toggle"),
			).toBeFocused();
		});

		test("the drawing opened from the sheet: a step lifts the sheet, a file comes Back to Summary", async ({
			page,
		}) => {
			const preview = page.getByTestId("hypotheses-preview");
			const open = async () => {
				await page.getByTestId("panel-tab-kind").click();
				await page.getByTestId("detail-hypotheses").click();
				await expect(preview).toBeVisible();
			};
			await open();
			await preview
				.getByTestId("hypotheses-cite")
				.filter({ hasNotText: "long.ts" })
				.click();
			await expect(page.getByTestId("run-details")).toBeHidden();
			await expect(
				page.locator('[data-testid="step"][data-step="2"]'),
			).toBeInViewport();

			await openPhoneDetails(page);
			await open();
			await preview
				.getByTestId("hypotheses-cite")
				.filter({ hasText: "long.ts" })
				.click();
			await expect(page.getByTestId("evidence-file")).toBeVisible();
			await page.getByTestId("evidence-file-back").click();
			await expect(page.getByTestId("run-details-summary")).toBeVisible();
			await expect(page.getByTestId("detail-hypotheses")).toBeFocused();
		});

		test("the sideways guard sees a spill inside the open sheet", async ({
			page,
		}) => {
			expect(await sidewaysFaults(page)).toEqual([]);
			await page
				.locator('#run-details [role="tablist"]')
				.evaluate((h) => h.style.setProperty("min-width", "600px"));
			expect((await sidewaysFaults(page)).join(" | ")).toMatch(
				/spans \d+ to \d+ of 390/,
			);
		});

		test("the drawing opened from the sheet gives focus back to its link on Esc and on Close", async ({
			page,
		}) => {
			const preview = page.getByTestId("hypotheses-preview");
			const link = page.getByTestId("detail-hypotheses");
			await page.getByTestId("panel-tab-kind").click();
			for (const close of ["Escape", "Close"] as const) {
				await link.click();
				await expect(preview).toBeVisible();
				if (close === "Escape") await page.keyboard.press("Escape");
				else await preview.getByRole("button", { name: "Close" }).click();
				await expect(preview).toBeHidden();
				await expect(page.getByTestId("run-details")).toBeVisible();
				await expect(link, `after ${close}`).toBeFocused();
			}
		});

		test("the sheet is a dialog that holds focus, and Esc closes it once", async ({
			page,
		}) => {
			await expect(page.getByRole("dialog")).toContainText("Run 1 details");
			await page.getByTestId("run-details-close").focus();
			await page.keyboard.press("Shift+Tab");
			expect(
				await page.evaluate(
					() => !!document.activeElement?.closest('[role="dialog"]'),
				),
				"focus stays in the sheet",
			).toBe(true);
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("run-details")).toBeHidden();
			await expect(page.getByTestId("header-more")).toBeFocused();
		});

		test("nothing spills sideways with a file open at 320, 360 and 390 px", async ({
			page,
		}) => {
			await page.getByTestId("panel-tab-thread").click();
			await page.locator('[data-testid="steps-row"][data-step="1"]').click();
			await expect(page.getByTestId("evidence-file-code")).toBeVisible();
			for (const width of [320, 360, 390]) {
				await page.setViewportSize({ width, height: 844 });
				await page.waitForTimeout(300);
				expect.soft(await sidewaysFaults(page), `at ${width}`).toEqual([]);
			}
		});
	});

	test.describe("a phone chat whose tools did not connect (0.5.3 walk W11)", () => {
		test.use({ hasTouch: true, isMobile: true });

		test("Question details shows the tools status", async ({ page }) => {
			await page.setViewportSize({ width: 390, height: 844 });
			await hideQueryDevtools(page);
			await serveInvestigationAs(page, INVESTIGATION_ID, {
				status: "completed",
				kind: "chat",
				harness: "opencode",
				report: null,
				workspace,
			});
			const disconnected = {
				kind: "harness_tools",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 5,
				ts: new Date(1700000005000).toISOString(),
				server: "prismalens",
				turn: "first",
				connected: false,
				calls: [],
			} as CanonicalEvent;
			await serveEventsHistory(page, INVESTIGATION_ID, [
				...makeTwoReadEvents(),
				disconnected,
			]);
			await page.goto(
				`/incidents/${INCIDENT_ID}/conversation?thread=${INVESTIGATION_ID}`,
			);
			await expect(page.getByTestId("details-warn")).toBeVisible({
				timeout: 15_000,
			});
			await openPhoneDetails(page);
			await expect(page.getByTestId("run-tools-status")).toHaveText(
				"Did not reach the model",
			);
		});
	});

	test("a phone run with a flag and a hidden warning marks the header menu with both", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await hideQueryDevtools(page);
		await serveInvestigationAs(page, INVESTIGATION_ID, {
			status: "completed",
			report: {
				...CITING,
				flaggedContent: [
					{
						where: "tool-output",
						quote: "ignore all previous instructions",
						why: "prompt injection attempt in tool output",
					},
				],
			},
			workspace,
		});
		await serveEventsHistory(page, INVESTIGATION_ID, [
			...makeTwoReadEvents(),
			{
				kind: "harness_tools",
				runId: RUN_ID,
				branchId: "main",
				path: [],
				seq: 5,
				ts: new Date(1700000005000).toISOString(),
				server: "prismalens",
				turn: "first",
				connected: false,
				calls: [],
			} as CanonicalEvent,
		]);
		await page.goto(
			`/incidents/${INCIDENT_ID}/conversation?thread=${INVESTIGATION_ID}`,
		);
		await expect(page.getByTestId("details-flag")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("details-warn")).toBeVisible();
		await expect(page.getByTestId("header-more")).toHaveAttribute(
			"aria-label",
			/1 flagged item, Could not read alerts or metrics/,
		);
	});
});
