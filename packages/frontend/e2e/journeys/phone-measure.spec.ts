// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:core

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { sidewaysFaults, visit } from "../steps/product";

// The walk's browser drew real scrollbars, which narrow a scrolling pane; headless hides them by default.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

const WIDTHS = [320, 360, 390] as const;

/** One row of the walk's measurement: the document, the scrolling pane, and each named box. */
async function measure(page: Page, pane: string, ids: readonly string[]) {
	return page.evaluate(
		({ pane, ids }) => {
			const de = document.documentElement;
			const p = document.querySelector<HTMLElement>(pane);
			if (!p) throw new Error(`Missing ${pane} at ${innerWidth}`);
			const boxes: Record<string, string> = {};
			const over: string[] = [];
			for (const id of ids) {
				const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
				const r = el?.getBoundingClientRect();
				if (!el || !r || r.width === 0 || !el.checkVisibility()) {
					boxes[id] = "hidden";
					continue;
				}
				boxes[id] = `${Math.round(r.left)}-${Math.round(r.right)}`;
				if (r.right > innerWidth + 0.5) over.push(id);
			}
			return {
				doc: `${de.scrollWidth}/${de.clientWidth}`,
				docOver: de.scrollWidth > de.clientWidth,
				pane: `${p.scrollWidth}/${p.clientWidth}`,
				paneOver: p.scrollWidth > p.clientWidth,
				boxes,
				over,
			};
		},
		{ pane, ids },
	);
}

/** Measures at 320, 360 and 390 px, logs the table, and asserts once per width. */
async function walk(
	page: Page,
	label: string,
	pane: string,
	ids: readonly string[],
	ready: () => Promise<void>,
) {
	const rows: string[] = [
		`${label}: width | doc sw/cw | ${pane} sw/cw | ${ids.join(" | ")}`,
	];
	for (const width of WIDTHS) {
		await page.setViewportSize({ width, height: 844 });
		await page.waitForTimeout(300);
		await ready();
		await expect(page.locator(pane)).toBeVisible();
		const m = await measure(page, pane, ids);
		rows.push(
			`${width} | ${m.doc} | ${m.pane} | ${ids.map((id) => m.boxes[id]).join(" | ")}`,
		);
		expect.soft(m.docOver, `${label} document at ${width}`).toBe(false);
		expect.soft(m.paneOver, `${label} ${pane} at ${width}`).toBe(false);
		expect.soft(m.over, `${label} boxes past ${width}`).toEqual([]);
	}
	console.log(rows.join("\n"));
	await test.info().attach(`${label} measurements`, { body: rows.join("\n") });
}

test("an ordinary thread fits the phone with its title and input visible", async ({
	page,
	agents,
}) => {
	test.setTimeout(90_000);
	agents.install(["claude-agent-acp"], "claude");
	await page.request.post("/api/settings/harness/check", {
		data: { id: "claude-code" },
	});
	await page.request.patch("/api/settings/harness", {
		data: { harness: "claude-code" },
	});
	await visit(page, "/new?none=true", "home");
	await page.getByTestId("composer-input").fill("Check the checkout queue");
	await page.getByTestId("composer-send").click();
	await expect(page).toHaveURL(/\/threads\/[^/]+$/);
	await walk(
		page,
		"ordinary-thread",
		'[data-testid="transcript-scroller"]',
		["thread-title", "composer-input"],
		async () => {
			await expect(page.getByTestId("thread-title")).toBeVisible();
			await expect(page.getByTestId("composer-input")).toBeVisible();
		},
	);
});

test("a restart notice naming a long thread title keeps a 320px phone page its own width", async ({
	page,
}) => {
	const title = "Reconcile".repeat(12);
	await page.route(
		(url) => url.pathname.endsWith("/restart"),
		(route) =>
			route.request().method() === "GET"
				? route.fulfill({
						status: 200,
						contentType: "application/json",
						body: JSON.stringify({
							at: new Date().toISOString(),
							stoppedAt: null,
							resumed: [],
							skipped: [
								{
									investigationId: "thread-long",
									title,
									reason: "harness_missing",
								},
							],
						}),
					})
				: route.fallback(),
	);
	await page.setViewportSize({ width: 320, height: 844 });
	await visit(page, "/new?none=true", "home");
	const open = page.getByTestId("restart-notice-open").first();
	await expect(open).toHaveText(`Open ${title}`);
	const widths = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth,
	}));
	expect(widths).toEqual({ scroll: 320, client: 320 });
	expect(await sidewaysFaults(page)).toEqual([]);
	await expect(open).toBeInViewport({ ratio: 1 });
});

// Its beforeEach empties the stack (Reset data), so it runs alone after the rest (#1154).
