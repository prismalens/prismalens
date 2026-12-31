// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/panel

import { expect, type Page } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { sidewaysFaults } from "../steps/product";
import {
	eventFactory,
	forgetPanelWidth,
	hideQueryDevtools,
	RUN_ID,
	serveChat,
	THREAD_ID,
} from "./live-stream-fixtures";
import { openFromList, panelTab, withMovableTabs } from "./panel-tabs";

const HEAD = "a".repeat(40);
const RUN_URL = threadPath(THREAD_ID);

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
	compare: [],
};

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
	await page.addInitScript(() =>
		localStorage.setItem("pl.transcriptView", "full"),
	);
	await serveChat(page, readEvent(reads), () => ({ workspace }));
	const content = "export const gateway = {\n  timeoutMs: 800,\n};\n";
	await page.route(
		(url) => url.pathname === `/api${RUN_URL}/changes`,
		(route) =>
			route.fulfill({
				json: {
					repos: [
						{
							state: "ok",
							repo: "repo",
							base: HEAD,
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
								from: HEAD,
								to: HEAD,
								turn: null,
								live: false,
							},
						},
					],
					turns: [],
				},
			}),
	);
	const files = `/api${threadPath(THREAD_ID)}/files`;
	const folders: Record<string, { folders: string[]; files: string[] }> = {
		"": { folders: ["src"], files: ["README.md"] },
		src: { folders: ["payments"], files: [] },
		"src/payments": { folders: [], files: ["client.ts", "other.ts"] },
	};
	await page.route(
		(url) => url.pathname === files,
		(route) => {
			const at = new URL(route.request().url()).searchParams.get("path") ?? "";
			return route.fulfill({
				json: { state: "ok", ...folders[at], stamp: null },
			});
		},
	);
	await page.route(
		(url) => url.pathname === `${files}/content`,
		(route) =>
			route.fulfill({ json: { state: "ok", contents: content, stamp: null } }),
	);
	await page.route(
		(url) => url.pathname === `${files}/search`,
		(route) => {
			const q = new URL(route.request().url()).searchParams.get("q") ?? "";
			const found = [
				"README.md",
				"src/payments/client.ts",
				"src/payments/other.ts",
			]
				.filter((path) => path.includes(q))
				.map((path) => ({ root: "repo", path }));
			return route.fulfill({ json: { files: found, total: found.length } });
		},
	);
	await page.goto(url);
	await expect(page.getByTestId("transcript")).toBeVisible({ timeout: 15_000 });
}

test.describe("Panel views (#973)", () => {
	test("a Read step opens the file in its own tab; Back, Forward and reload show what the URL names", async ({
		page,
	}) => {
		await setup(page);

		const step1 = page.locator('[data-testid="step"][data-step="1"]');
		await expect(step1).toBeVisible({ timeout: 15_000 });
		if (!(await step1.getByTestId("step-body").isVisible()))
			await step1.getByTestId("step-toggle").click();
		await page.locator("#open-step-1").click();

		await expect(panelTab(page, "file")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(page.getByTestId("file-view-code")).toBeVisible();
		await expect(page).toHaveURL(/panel=files/);
		await expect(page).toHaveURL(/path=repo%3Asrc%2Fpayments%2Fclient\.ts/);

		await page.goBack();
		await expect(page.getByTestId("file-view-code")).toHaveCount(0);
		await expect
			.soft(page.locator("#open-step-1"))
			.toBeFocused({ timeout: 2000 });

		await page.goForward();
		await expect(page.getByTestId("file-view-code")).toBeVisible();
		await page.reload();
		await expect(page.getByTestId("file-view-code")).toBeVisible({
			timeout: 15_000,
		});
		await page.goBack();
		await expect(page.getByTestId("file-view-code")).toHaveCount(0);

		// The browser's Back returns focus to the step too (#975 OBJ-008).
		if (!(await step1.getByTestId("step-body").isVisible()))
			await step1.getByTestId("step-toggle").click();
		await page.locator("#open-step-1").click();
		await expect(page.getByTestId("file-view-code")).toBeVisible();
		await page.goBack();
		await expect(page.getByTestId("file-view-code")).toHaveCount(0);
		await expect(page.locator("#open-step-1")).toBeFocused({ timeout: 2500 });
	});

	test("on a phone, a sheet opened for a file closes with it on Back, again after Forward", async ({
		page,
	}) => {
		await setup(page, 390);

		const step1 = page.locator('[data-testid="step"][data-step="1"]');
		await expect(step1).toBeVisible({ timeout: 15_000 });
		if (!(await step1.getByTestId("step-body").isVisible()))
			await step1.getByTestId("step-toggle").click();
		await page.locator("#open-step-1").click();
		const sheet = page.getByRole("dialog", { name: /thread panel/i });
		await expect(sheet.getByTestId("file-view-code")).toBeVisible();
		for (let i = 0; i < 2; i++) {
			await page.goBack();
			await expect(sheet).toHaveCount(0);
			await page.goForward();
			await expect(sheet.getByTestId("file-view-code")).toBeVisible();
		}
		await page.goBack();
		await expect(sheet).toHaveCount(0);
	});

	test("Files opens a folder and a file by keyboard, and Back returns to that file's row", async ({
		page,
	}) => {
		await setup(page);
		await page.getByTestId("panel-toggle").click();
		await openFromList(page, "files");
		await expect(page).toHaveURL(/panel=files/);
		const tree = page.getByRole("tree", { name: "Files", exact: true });
		await tree.getByRole("treeitem", { name: "src" }).press("ArrowRight");
		await tree.getByRole("treeitem", { name: "payments" }).press("ArrowRight");
		const item = tree.getByRole("treeitem", { name: /client\.\s?ts/ });
		await item.press("Enter");
		await expect(page.getByTestId("file-view-code")).toBeVisible();
		await expect(page).toHaveURL(/path=repo%3Asrc%2Fpayments%2Fclient\.ts/);
		await page.getByTestId("file-view-back").click();
		await expect(item).toBeFocused({ timeout: 2000 });

		// The same row again: it is selected already, and still opens.
		await item.click();
		await expect(page.getByTestId("file-view-code")).toBeVisible();
	});

	test("a file opened from the transcript shows its folders open on Back", async ({
		page,
	}) => {
		await setup(page);
		const step1 = page.locator('[data-testid="step"][data-step="1"]');
		if (!(await step1.getByTestId("step-body").isVisible()))
			await step1.getByTestId("step-toggle").click();
		await expect(page.locator("#open-step-1")).toHaveText("Open the file");
		await page.locator("#open-step-1").click();
		await expect(page.getByTestId("file-view-code")).toBeVisible();
		await page.getByTestId("file-view-back").click();
		await expect(
			page
				.getByRole("tree", { name: "Files", exact: true })
				.getByRole("treeitem", { name: /client\.\s?ts/ }),
		).toBeFocused({ timeout: 2000 });
	});
});

test.describe("Thread panel navigation", () => {
	test("links to Changes and Files open the requested view and closing clears its URL", async ({
		page,
	}) => {
		await setup(page, 1440, `${RUN_URL}?panel=changes`);
		await expect(panelTab(page, "changes")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(page.getByTestId("diff-surface")).toBeVisible();
		await expect(page.getByTestId("diff-empty")).toHaveText("No changes here");
		await page.getByTestId("panel-toggle").click();
		await expect(panelTab(page, "changes")).toHaveCount(0);
		await expect(page).not.toHaveURL(/panel=/);
		await page.setViewportSize({ width: 900, height: 844 });
		await page.goto(
			`${RUN_URL}?panel=files&path=${encodeURIComponent("repo:src/payments/client.ts")}`,
		);
		await expect(page).toHaveURL(/panel=files/);
		await expect(page).toHaveURL(/path=repo%3Asrc%2Fpayments%2Fclient\.ts/);
		await expect(page.getByTestId("file-view-code")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("file-view-code")).toHaveCount(0);
		await expect(page).not.toHaveURL(/panel=|path=/);
	});
	for (const width of [1440, 390, 320]) {
		test(`thread panel tabs fit at ${width}px`, async ({ page }) => {
			await setup(page, width, `${RUN_URL}?panel=files`);
			const panel = page.getByTestId("thread-panel");
			if (width !== 1440) {
				// A phone lists its tabs behind the shown one's name.
				await expect(panel.getByRole("tab")).toHaveCount(0);
				await panel.getByRole("button", { name: "Files, 1 open tab" }).click();
				await expect(page.getByTestId("panel-tab-list-row")).toHaveText([
					"Files",
				]);
				return;
			}
			await expect(panelTab(page, "files")).toHaveAttribute(
				"aria-selected",
				"true",
			);
			expect(
				(await page.getByTestId("panel-right").boundingBox())?.width,
			).toBeCloseTo(420, -1);
		});
	}
	test("an external link in a thread answer opens a separate browser tab", async ({
		page,
	}) => {
		const events = eventFactory("root");
		const url = "https://example.org/status";
		await serveChat(page, [
			events.agentStep("agent", `See [service status](${url})`),
			events.branchDone(),
		]);
		await page.goto(RUN_URL);
		const link = page.getByRole("link", { name: "service status" });
		await expect(link).toBeVisible();
		await expect(link).toHaveAttribute("target", "_blank");
		await expect(link).toHaveAttribute("rel", "noreferrer");
		await page
			.context()
			.route(url, (route) =>
				route.fulfill({ contentType: "text/html", body: "<p>Status</p>" }),
			);
		const [tab] = await Promise.all([page.waitForEvent("popup"), link.click()]);
		await expect(tab).toHaveURL(url);
		expect(await tab.evaluate(() => window.opener === null)).toBe(true);
		await tab.close();
		await expect(link).toHaveAttribute("href", url);
	});
	test("in the desktop app, the guest stays one mounted page over its slot, steps aside for a dialog and never sets bounds", async ({
		page,
	}) => {
		await page.addInitScript(() => {
			const calls: string[] = [];
			(window as unknown as { __calls: string[] }).__calls = calls;
			// Any call but the three subscriptions below would be the app steering the page.
			const known: Record<string, unknown> = {
				onGuests: (listener: (g: { tab: string; token: string }[]) => void) => {
					calls.push("onGuests");
					listener([{ tab: "slot-1", token: "guest-1" }]);
					return () => {};
				},
				onLeave: () => {
					calls.push("onLeave");
					return () => {};
				},
				onPress: () => {
					calls.push("onPress");
					return () => {};
				},
			};
			(window as unknown as { prismalensDesktop: unknown }).prismalensDesktop =
				{
					platform: "win32",
					setTheme: () => {},
					browser: new Proxy(known, {
						get: (target, name: string) =>
							target[name] ??
							((..._args: unknown[]) => {
								calls.push(name);
								return () => {};
							}),
					}),
				};
		});
		await page.route(
			(url) => url.pathname === `/api${RUN_URL}/browser`,
			(route) =>
				route.fulfill({
					json: {
						engine: "running",
						engineName: "Chromium",
						canDrive: true,
						tabs: [
							{
								id: "t1",
								threadId: THREAD_ID,
								url: "https://status.example.invalid/d/x",
								title: "Status",
								loading: false,
								owner: "human",
								generation: 1,
								lastAction: null,
								busy: false,
								guest: {
									slot: "slot-1",
									temporary: null,
									refused: null,
									login: false,
								},
							},
						],
						agentTab: null,
					},
				}),
		);
		await setup(page, 1440, `${RUN_URL}?panel=new`);
		await openFromList(page, "browser");
		await expect(panelTab(page, "browser")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		const slot = page.getByTestId("browser-slot");
		const guest = page.locator("webview");
		await expect(slot).toBeVisible();
		await expect(guest).toHaveCount(1);
		await expect(guest).toHaveAttribute("src", "about:blank#guest-1");
		const calls = () =>
			page.evaluate(() => (window as unknown as { __calls: string[] }).__calls);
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
		// Leaving the tab parks the guest behind the page without unmounting it; coming back finds the same node (#977 OBJ-006).
		await openFromList(page, "changes");
		await expect(slot).toBeHidden();
		await expect(guest).toHaveCount(1);
		await expect(guest).toHaveAttribute("data-shown", "false");
		await expect(guest).toHaveAttribute("aria-hidden", "true");
		await expect.poll(async () => (await topmost(center)).guest).toBe(false);
		await openFromList(page, "files");
		await panelTab(page, "browser").click();
		await expect(slot).toBeVisible();
		await expect(guest).toHaveAttribute("data-shown", "true");
		await expect.poll(async () => (await topmost(center)).guest).toBe(true);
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
		await page.keyboard.press("Control+K");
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
		expect(
			(await calls()).filter(
				(c) => !["onGuests", "onLeave", "onPress"].includes(c),
			),
		).toEqual([]);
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
			(url) => url.pathname === `/api${threadPath(THREAD_ID)}/browser`,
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
		await setup(page, 1440, `${RUN_URL}?panel=new`);
		await openFromList(page, "browser");
		await expect(panelTab(page, "browser")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(page.getByTestId("host-browser")).toBeVisible();
		await expect(page.getByTestId("browser-empty")).toBeVisible();
		await expect(page.getByTestId("browser-tab")).toHaveCount(0);
		await expect(page.getByTestId("browser-slot")).toHaveCount(0);
		await expect(page.locator("webview")).toHaveCount(0);
		await expect(page.getByTestId("thread-page")).toBeVisible();
		expect(
			await page.evaluate(
				() => (window as unknown as { __calls: string[] }).__calls,
			),
		).toEqual([]);
		expect(pageErrors).toEqual([]);
	});
});

test("arrow keys select and focus the adjacent thread panel tab", async ({
	page,
}) => {
	await setup(page, 1440, `${RUN_URL}?panel=files`);
	const files = panelTab(page, "files");
	const changes = panelTab(page, "changes");
	await openFromList(page, "changes");
	await expect(changes).toHaveAttribute("aria-selected", "true");
	await files.click();
	await files.focus();
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("Enter");
	await expect(changes).toHaveAttribute("aria-selected", "true");
	await expect(changes).toBeFocused();
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("Enter");
	await expect(files).toHaveAttribute("aria-selected", "true");
	await expect(files).toBeFocused();
});
for (const width of [320, 360, 390]) {
	test(`a file fits the sheet at ${width}px`, async ({ page }) => {
		await setup(
			page,
			width,
			`${RUN_URL}?panel=files&path=repo:src/payments/client.ts`,
		);
		await expect(page.getByTestId("file-view-code")).toBeVisible();
		await expect.poll(() => sidewaysFaults(page)).toEqual([]);
	});
}

test("a file is found by name in the Files tab, and Enter opens it", async ({
	page,
}) => {
	await setup(page, 1440, `${RUN_URL}?panel=files`);
	const name = page.getByTestId("files-search");
	await name.fill("client");
	const found = page
		.getByRole("tree", { name: "Files found" })
		.getByRole("treeitem", { name: /client\.\s?ts/ });
	await expect(found).toBeVisible();
	// Enter in the field moves into the results, whose first row is the file's folder.
	await name.press("Enter");
	await page.keyboard.press("ArrowDown");
	await expect(found).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(page.getByTestId("file-view-code")).toBeVisible();
	await expect(page).toHaveURL(/path=repo%3Asrc%2Fpayments%2Fclient\.ts/);
	const back = page.getByTestId("file-view-back");
	await expect(back).toHaveText("Files");
	await expect(back).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(found).toBeFocused();
	// The file's tab, shown again from the row of tabs, leaves the keyboard on the tab.
	await page.keyboard.press("Enter");
	await expect(back).toBeFocused();
	await panelTab(page, "files").click();
	await expect(found).toBeVisible();
	await panelTab(page, "file").click();
	await expect(back).toBeVisible();
	await page.waitForTimeout(300);
	await expect(back).not.toBeFocused();
	await panelTab(page, "files").click();
	await name.press("Escape");
	await expect(name).toHaveValue("");
	await expect(name).toBeFocused();
});

test("in a split at 1280 a file's name and every action fit its half", async ({
	page,
}) => {
	await withMovableTabs(page);
	let letRead = () => {};
	const held = new Promise<void>((done) => {
		letRead = done;
	});
	await page.route(
		(url) => url.pathname === "/api/settings/person",
		async (route) => {
			if (route.request().method() === "GET") await held;
			await route.continue();
		},
	);
	await setup(
		page,
		1280,
		`${RUN_URL}?panel=files&path=repo:src/payments/client.ts`,
	);
	await openFromList(page, "files");
	await panelTab(page, "file").click({ button: "right" });
	await page.getByTestId("menu-splitRight").click();
	const half = page.getByTestId("panel-body").filter({
		has: page.getByTestId("file-view"),
	});
	await expect
		.poll(async () => (await half.boundingBox())?.width ?? 0)
		.toBeLessThan(300);
	// The settings read lands after the split, and leaves the widened panel as it is.
	const read = page.waitForResponse(
		(r) =>
			new URL(r.url()).pathname === "/api/settings/person" &&
			r.request().method() === "GET",
	);
	letRead();
	await (await read).finished();
	const widest = await half.evaluate(async (el) => {
		let most = 0;
		for (let i = 0; i < 30; i++) {
			await new Promise(requestAnimationFrame);
			most = Math.max(most, el.getBoundingClientRect().width);
		}
		return most;
	});
	expect(widest).toBeLessThan(300);
	const at = await half.boundingBox();
	if (!at) throw new Error("the split half has no box");
	for (const id of ["back", "editor", "copy", "attach"]) {
		const box = await half.getByTestId(`file-view-${id}`).boundingBox();
		if (!box) throw new Error(`${id} has no box`);
		expect(box.x, id).toBeGreaterThanOrEqual(at.x);
		expect(box.x + box.width, id).toBeLessThanOrEqual(at.x + at.width);
	}
	// The path may lose its front, never the file's name at its end.
	const name = await half
		.getByText("src/payments/client.ts", { exact: true })
		.evaluate((bdi) => {
			const el = bdi.parentElement;
			const text = bdi.firstChild;
			if (!el) throw new Error("the path has no line");
			if (!text?.textContent) throw new Error("the path has no text");
			const end = document.createRange();
			end.setStart(text, text.textContent.lastIndexOf("/") + 1);
			end.setEnd(text, text.textContent.length);
			const box = el.getBoundingClientRect();
			const at = end.getBoundingClientRect();
			return {
				says: end.toString(),
				cutLeft: Math.max(0, Math.round(box.left - at.left)),
				cutRight: Math.max(0, Math.round(at.right - box.right)),
			};
		});
	expect(name).toEqual({ says: "client.ts", cutLeft: 0, cutRight: 0 });
});

for (const width of [1440, 390])
	test(`an old address or saved layout of the Details tab opens the thread alone at ${width}px`, async ({
		page,
	}) => {
		await page.addInitScript((id) => {
			localStorage.setItem(`pl.panel.tab.${id}`, "thread");
			localStorage.setItem(
				`pl.panel.layout.${id}`,
				JSON.stringify({ split: "thread", ratio: 0.5, opened: ["thread"] }),
			);
		}, RUN_URL.split("/").at(-1));
		await setup(page, width, `${RUN_URL}?panel=thread&section=machine`);
		await expect(page.getByTestId("thread-page")).toBeVisible();
		await expect(page.getByTestId("thread-title")).toBeVisible();
		await expect(page.getByTestId("thread-panel")).toHaveCount(0);
		await page.goto(`${RUN_URL}?panel=changes&split=thread`);
		await expect(page.locator('[data-tab="changes"]')).toBeVisible();
		await expect(
			page.getByTestId("panel-body").filter({ visible: true }),
		).toHaveCount(1);
		await expect(page.getByText("Details", { exact: true })).toHaveCount(0);
	});
