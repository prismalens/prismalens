// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/panel

import { expect, type Page } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/contracts";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import {
	forgetPanelWidth,
	hideQueryDevtools,
	INVESTIGATION_ID,
	RUN_ID,
	serveEventsHistory,
	serveInvestigationAs,
} from "./live-stream-fixtures";

// The panel's views (#973): Files (the tree and the file at its commit) and Changes (a recorded pair).
const INCIDENT_ID = "b0111111-1111-4111-8111-111111111111";
const HEAD = "a".repeat(40);
const BASE = "c".repeat(40);
const RUN_URL = `/incidents/${INCIDENT_ID}/conversation?thread=${INVESTIGATION_ID}`;

const compare = {
	repo: "repo",
	head: HEAD,
	headKind: "deployment",
	headName: "v2.14.0",
	base: BASE,
	baseKind: "deployment",
	baseName: "v2.13.2",
	between: 3,
};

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
			head: HEAD,
			branch: "main",
			services: [],
		},
	],
	compare: [compare],
};

const PATCH = [
	"diff --git a/src/payments/client.ts b/src/payments/client.ts",
	"index 1111111..2222222 100644",
	"--- a/src/payments/client.ts",
	"+++ b/src/payments/client.ts",
	"@@ -1,3 +1,3 @@",
	" export const gateway = {",
	"-  timeoutMs: 3000,",
	"+  timeoutMs: 800,",
	" };",
	"",
].join("\n");

function readEvent(n = 1): CanonicalEvent[] {
	const base = (seq: number) => ({
		runId: RUN_ID,
		branchId: "main",
		path: [] as string[],
		seq,
		ts: new Date(1700000000000 + seq * 1000).toISOString(),
	});
	return Array.from({ length: n }, (_, i) => {
		const path = `repo/src/payments/client${i % 12 || ""}.ts`;
		const id = `read-${i + 1}`;
		return [
			{
				kind: "agent_step",
				...base(2 * i + 1),
				label: "agent",
				text: "Reading the client",
				toolCalls: [
					{ toolCallId: id, name: "read_file", args: { path, offset: 2 } },
				],
			},
			{
				kind: "tool_result",
				...base(2 * i + 2),
				label: null,
				result: {
					toolCallId: id,
					name: "read_file",
					toolCategory: "file",
					ok: true,
					source: `read_file(${path})`,
					preview: "read",
				},
			},
		];
	}).flat() as CanonicalEvent[];
}

async function setup(page: Page, width = 1440, url = RUN_URL, reads = 1) {
	await forgetPanelWidth(page);
	await page.setViewportSize({ width, height: 900 });
	await hideQueryDevtools(page);
	await serveInvestigationAs(page, INVESTIGATION_ID, {
		status: "completed",
		workspace,
	});
	await serveEventsHistory(page, INVESTIGATION_ID, readEvent(reads));
	const content = "export const gateway = {\n  timeoutMs: 800,\n};\n";
	await page.route(
		(url) => url.pathname === `/api${threadPath(INVESTIGATION_ID)}/blob`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					state: "ok",
					repo: "repo",
					sha: HEAD,
					path: "src/payments/client.ts",
					kind: "file",
					size: content.length,
					oid: "b".repeat(40),
					content,
					omitted: null,
				}),
			}),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(INVESTIGATION_ID)}/diff`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					state: "ok",
					comparison: compare,
					files: [
						{
							path: "src/payments/client.ts",
							oldPath: null,
							additions: 1,
							deletions: 1,
						},
					],
					patch: PATCH,
					omitted: null,
				}),
			}),
	);
	await page.route(
		(url) => url.pathname === `/api${threadPath(INVESTIGATION_ID)}/tree`,
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({
					state: "ok",
					repo: "repo",
					sha: HEAD,
					prefix: null,
					entries: [
						{ name: "README.md", path: "README.md", type: "file" },
						{
							name: "client.ts",
							path: "src/payments/client.ts",
							type: "file",
						},
					],
					truncated: false,
				}),
			}),
	);
	await page.goto(url);
	await expect(page.getByTestId("run-page")).toBeVisible({ timeout: 15_000 });
}

test.describe("Panel views (#973)", () => {
	test("a Read step opens the file under Files; Back, Forward and reload show what the URL names", async ({
		page,
	}) => {
		await setup(page);
		await page.getByTestId("tools-expand").first().click();
		const step1 = page.locator('[data-testid="step"][data-step="1"]');
		await expect(step1).toBeVisible({ timeout: 15_000 });
		if (!(await step1.getByTestId("step-body").isVisible()))
			await step1.getByTestId("step-toggle").click();
		await page.locator("#open-step-1").click();

		await expect(page.getByTestId("run-details-tab-files")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await expect(page.getByTestId("evidence-file")).toBeVisible();
		await expect(page).toHaveURL(/panel=files/);
		await expect(page).toHaveURL(/file=repo%3Asrc%2Fpayments%2Fclient\.ts/);

		await page.getByTestId("evidence-file-back").click();
		await expect(page.getByTestId("evidence-file")).toHaveCount(0);
		await expect(page.locator("#open-step-1")).toBeFocused();

		await page.goForward();
		await expect(page.getByTestId("evidence-file")).toBeVisible();
		await page.reload();
		await expect(page.getByTestId("evidence-file")).toBeVisible({
			timeout: 15_000,
		});
		await page.goBack();
		await expect(page.getByTestId("evidence-file")).toHaveCount(0);

		// The browser's Back returns focus to the step too (#975 OBJ-008).
		if (await page.getByTestId("tools-expand").first().isVisible()) {
			await page.getByTestId("tools-expand").first().click();
		}
		if (!(await step1.getByTestId("step-body").isVisible()))
			await step1.getByTestId("step-toggle").click();
		await page.locator("#open-step-1").click();
		await expect(page.getByTestId("evidence-file")).toBeVisible();
		await page.goBack();
		await expect(page.getByTestId("evidence-file")).toHaveCount(0);
		await expect(page.locator("#open-step-1")).toBeFocused();
	});

	test("on a phone, a sheet opened for a file closes with it on Back, again after Forward", async ({
		page,
	}) => {
		await setup(page, 390);
		await page.getByTestId("tools-expand").first().click();
		const step1 = page.locator('[data-testid="step"][data-step="1"]');
		await expect(step1).toBeVisible({ timeout: 15_000 });
		if (!(await step1.getByTestId("step-body").isVisible()))
			await step1.getByTestId("step-toggle").click();
		await page.locator("#open-step-1").click();
		const sheet = page.getByRole("dialog", { name: /details/i });
		await expect(sheet.getByTestId("evidence-file")).toBeVisible();
		for (let i = 0; i < 2; i++) {
			await page.goBack();
			await expect(sheet).toHaveCount(0);
			await page.goForward();
			await expect(sheet.getByTestId("evidence-file")).toBeVisible();
		}
		await page.goBack();
		await expect(sheet).toHaveCount(0);
	});

	test("Files lists what the run touched in a named tree", async ({ page }) => {
		await setup(page);
		await page.getByTestId("panel-toggle").click();
		await page.getByTestId("panel-tab-changes").click();
		await page.getByTestId("run-details-tab-files").click();
		await expect(page).toHaveURL(/panel=files/);
		await expect(page.getByTestId("run-details-tab-files")).toContainText("1");
		const tree = page.getByRole("tree", { name: "Files this run touched" });
		await expect(tree).toBeVisible();
		const item = tree.getByRole("treeitem", { name: /client\.\s?ts/ });
		await expect(item).toBeVisible();
		await item.click();
		await expect(page.getByTestId("evidence-file")).toBeVisible();
	});

	test("All files opens a folder by keyboard with its files already listed", async ({
		page,
	}) => {
		await setup(page);
		await page.getByTestId("panel-toggle").click();
		await page.getByTestId("panel-tab-changes").click();
		await page.getByTestId("run-details-tab-files").click();
		await page.getByTestId("files-mode-all").click();
		const tree = page.getByRole("tree", { name: /All files at/ });
		const folder = tree.getByRole("treeitem", { name: /src/ }).first();
		await expect(folder).toBeVisible();
		await folder.focus();
		await page.keyboard.press("ArrowRight");
		await expect(
			tree.getByRole("treeitem", { name: /client\.\s?ts/ }),
		).toBeVisible();
	});

	test("Changes names the recorded pair and draws its diff split, or unified when narrow", async ({
		page,
	}) => {
		await setup(page);
		await page.getByTestId("panel-toggle").click();
		await page.getByTestId("panel-tab-changes").click();
		await page.getByTestId("run-details-tab-changes").click();
		await expect(page.getByTestId("changes-label")).toHaveText(
			"Deployment v2.14.0 against deployment v2.13.2, 3 commits",
		);
		const diff = page.getByTestId("changes-diff");
		await expect(diff).toBeVisible();
		// The default panel is narrower than the split breakpoint.
		await expect(diff).toHaveAttribute("data-style", "unified");
		await expect(page.getByTestId("changes-style-split")).toHaveCount(0);
		// The panel's drag stops short of two code columns; Expand gives it the room (#1101 cat 21).
		await page.getByTestId("panel-widen").click();
		await page.getByTestId("changes-style-split").click();
		await expect(diff).toHaveAttribute("data-style", "split");
		await page.getByTestId("changes-style-unified").click();
		await expect(diff).toHaveAttribute("data-style", "unified");
	});

	test("a run that recorded no pair says so", async ({ page }) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await hideQueryDevtools(page);
		await serveInvestigationAs(page, INVESTIGATION_ID, {
			status: "completed",
			workspace: { ...workspace, compare: undefined },
		});
		await page.goto(`${RUN_URL}&panel=changes`);
		await expect(page.getByTestId("run-page")).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId("changes-none")).toBeVisible();
	});

	test("a link naming a tab opens the panel on it; closing the panel drops the tab and file from the URL", async ({
		page,
	}) => {
		await setup(page, 1440, `${RUN_URL}&panel=changes`);
		await expect(page.getByTestId("run-details-tab-changes")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await expect(page.getByTestId("changes-diff")).toBeVisible();
		await page.getByTestId("panel-toggle").click();
		await expect(page.getByTestId("run-details-tab-changes")).toHaveCount(0);
		await expect(page).not.toHaveURL(/panel=/);

		await page.goto(
			`${RUN_URL}&panel=files&file=${encodeURIComponent("repo:src/payments/client.ts")}`,
		);
		await expect(page.getByTestId("evidence-file")).toBeVisible({
			timeout: 15_000,
		});
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("evidence-file")).toHaveCount(0);
		await expect(page).not.toHaveURL(/panel=|file=/);
	});

	// Tabs now scroll when they exceed the row (PR #1020).
	for (const width of [1440, 390, 320]) {
		test(`every tab fits the row at ${width === 1440 ? "the panel's default width" : `${width} px`}`, async ({
			page,
		}) => {
			await setup(page, width, `${RUN_URL}&panel=browser`, 120);
			// One panel (#1024): Incident, Details, Changes, and Browser for the run's links.
			const list = page.getByTestId("run-details").getByRole("tablist");
			await expect(list.getByRole("tab")).toHaveText([
				"Incident",
				"Details",
				"Changes",
				"Browser",
			]);
			await expect(page.getByTestId("panel-tab-browser")).toHaveAttribute(
				"aria-selected",
				"true",
			);
			if (width === 1440)
				expect(
					(await page.getByTestId("run-details").boundingBox())?.width,
				).toBeCloseTo(420, -1);
			await expect(list).toHaveAttribute("data-scroll-x");
		});
	}

	test("a conversation link opens its selected tab and file", async ({
		page,
	}) => {
		const file = encodeURIComponent("repo:src/payments/client.ts");
		await setup(
			page,
			1440,
			`/incidents/${INCIDENT_ID}/conversation?thread=${INVESTIGATION_ID}&panel=files&file=${file}`,
		);
		await expect(page).toHaveURL(/\/incidents\/[^/]+\/conversation\?/);
		await expect(page).toHaveURL(/panel=files/);
		await expect(page).toHaveURL(/file=repo%3Asrc%2Fpayments%2Fclient\.ts/);
		await expect(page.getByTestId("evidence-file")).toBeVisible();
	});
});

test.describe("Panel browser (#973)", () => {
	test("in a browser, the run's links open in a new tab", async ({ page }) => {
		await setup(page);
		await page.getByTestId("panel-toggle").click();
		await page.getByTestId("panel-tab-browser").click();
		await expect(page.getByText("Pages open in your browser")).toBeVisible();
		const links = page.getByTestId("browser-links").getByRole("link");
		const count = await links.count();
		for (let i = 0; i < count; i++) {
			await expect(links.nth(i)).toHaveAttribute("target", "_blank");
			await expect(links.nth(i)).toHaveAttribute("rel", /noopener/);
			expect(await links.nth(i).getAttribute("href")).toMatch(/^https?:\/\//);
		}
	});

	test("in the desktop app, the guest stays one mounted page over its slot, steps aside for a dialog and never sets bounds", async ({
		page,
	}) => {
		await page.addInitScript(() => {
			const calls: unknown[] = [];
			let onState: ((s: unknown) => void) | null = null;
			let onGuest: ((t: string | null) => void) | null = null;
			let state: unknown = null;
			(window as unknown as { __calls: unknown[] }).__calls = calls;
			(window as unknown as { prismalensDesktop: unknown }).prismalensDesktop =
				{
					platform: "win32",
					setTheme: () => {},
					browser: {
						open: (url: string) => {
							calls.push({ open: url });
							state = {
								url,
								title: "",
								canGoBack: false,
								canGoForward: false,
								loading: false,
								refused: null,
								popup: null,
								login: false,
								temporary: null,
								focused: false,
							};
							onGuest?.("guest-1");
							onState?.(state);
						},
						owner: (id: string) => calls.push({ owner: id }),
						go: (to: string) => {
							calls.push({ go: to });
							if (to === "state") onState?.(state);
						},
						onState: (l: (s: unknown) => void) => {
							onState = l;
							return () => {
								onState = null;
							};
						},
						onGuest: (l: (t: string | null) => void) => {
							onGuest = l;
							return () => {
								onGuest = null;
							};
						},
						onLeave: () => () => {},
						onPress: () => () => {},
					},
				};
		});
		await setup(page);
		await page.getByTestId("panel-toggle").click();
		await page.getByTestId("panel-tab-browser").click();
		await page.getByTestId("browser-address").fill("grafana.internal/d/x");
		await page.getByTestId("browser-address").press("Enter");
		const slot = page.getByTestId("browser-slot");
		const guest = page.locator("webview");
		await expect(slot).toBeVisible();
		await expect(guest).toHaveCount(1);
		await expect(guest).toHaveAttribute("src", "about:blank#guest-1");
		const calls = () =>
			page.evaluate(() => (window as unknown as { __calls: object[] }).__calls);
		expect((await calls()).filter((c) => "open" in c)).toEqual([
			{ open: "grafana.internal/d/x" },
		]);
		// CSS anchors the guest to the slot; the app never sends bounds (#1520).
		const overlap = async () => {
			const [s, g] = [await slot.boundingBox(), await guest.boundingBox()];
			return { s, g };
		};
		await expect
			.poll(async () => {
				const { s, g } = await overlap();
				return s && g
					? Math.max(
							Math.abs(s.x - g.x),
							Math.abs(s.y - g.y),
							Math.abs(s.width - g.width),
							Math.abs(s.height - g.height),
						) < 1
					: false;
			})
			.toBe(true);
		const { s: box } = await overlap();
		expect(box?.width).toBeGreaterThan(0);
		expect(box?.height).toBeGreaterThan(0);
		const center = {
			x: (box?.x ?? 0) + (box?.width ?? 0) / 2,
			y: (box?.y ?? 0) + (box?.height ?? 0) / 2,
		};
		const topmost = (at: { x: number; y: number }) =>
			page.evaluate(({ x, y }) => {
				const el = document.elementFromPoint(x, y);
				return { guest: el?.closest("webview") != null, found: el != null };
			}, at);
		expect(await topmost(center)).toEqual({ guest: true, found: true });
		await guest.evaluate((el) => {
			(el as unknown as { __same: boolean }).__same = true;
		});
		// Leaving the tab hides the guest without unmounting it; coming back finds the same node (#977 OBJ-006).
		await page.getByTestId("panel-tab-changes").click();
		await expect(slot).toHaveCount(0);
		await expect(guest).toHaveCount(1);
		await expect(guest).toBeHidden();
		await page.getByTestId("run-details-tab-files").click();
		await page.getByTestId("panel-tab-browser").click();
		await expect(slot).toBeVisible();
		await expect(guest).toBeVisible();
		expect(
			await guest.evaluate(
				(el) => (el as unknown as { __same?: boolean }).__same,
			),
		).toBe(true);
		await expect(guest).toHaveAttribute("src", "about:blank#guest-1");
		// A dialog sits over the guest instead of the guest being moved or resized.
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		const before = (await calls()).length;
		await page.keyboard.press("?");
		await expect(page.getByRole("dialog").last()).toBeVisible();
		await expect.poll(async () => (await topmost(center)).guest).toBe(false);
		expect((await topmost(center)).found).toBe(true);
		await expect(guest).toHaveCount(1);
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect.poll(async () => (await topmost(center)).guest).toBe(true);
		expect(
			await guest.evaluate(
				(el) => (el as unknown as { __same?: boolean }).__same,
			),
		).toBe(true);
		const all = await calls();
		expect(all.filter((c) => "bounds" in c)).toEqual([]);
		expect(all.slice(before).filter((c) => "open" in c)).toEqual([]);
	});

	test("an older desktop shell without the guest bridge shows the host browser, no guest and none of its calls", async ({
		page,
	}) => {
		await page.addInitScript(() => {
			const calls: string[] = [];
			(window as unknown as { __calls: string[] }).__calls = calls;
			const seen =
				(name: string) =>
				(..._args: unknown[]) => {
					calls.push(name);
					return () => {};
				};
			(window as unknown as { prismalensDesktop: unknown }).prismalensDesktop =
				{
					platform: "win32",
					setTheme: () => {},
					browser: {
						open: seen("open"),
						owner: seen("owner"),
						setBounds: seen("setBounds"),
						go: seen("go"),
						onState: seen("onState"),
					},
				};
		});
		const pageErrors: string[] = [];
		page.on("pageerror", (e) => pageErrors.push(e.message));
		await page.route(
			(url) => url.pathname === `/api${threadPath(INVESTIGATION_ID)}/browser`,
			(route) =>
				route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify({
						engine: "running",
						engineName: "Microsoft Edge",
						canDrive: true,
						tabs: [],
						agentTab: null,
					}),
				}),
		);
		await setup(page);
		await page.getByTestId("panel-toggle").click();
		await page.getByTestId("panel-tab-browser").click();
		await expect(page.getByTestId("host-browser")).toBeVisible();
		await expect(page.getByTestId("browser-empty")).toBeVisible();
		await expect(page.getByTestId("browser-tab")).toHaveCount(0);
		await expect(page.getByTestId("browser-slot")).toHaveCount(0);
		await expect(page.locator("webview")).toHaveCount(0);
		await expect(page.getByTestId("run-page")).toBeVisible();
		expect(
			await page.evaluate(
				() => (window as unknown as { __calls: string[] }).__calls,
			),
		).toEqual([]);
		expect(pageErrors).toEqual([]);
	});
});
