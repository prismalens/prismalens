// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings/apps

// Scratch only: pictures of Connected apps with made-up data.
import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { test } from "../steps/fixtures";

const limits = { scope: "work", level: "auto-edits", projects: null };
const app = (over: object) => ({
	id: "app-1",
	name: "Lab Notebook",
	kind: "other",
	address: "local",
	state: "connected",
	offReason: null,
	offAt: null,
	limits,
	through: "localhost:6474",
	allowedAt: "2026-10-12T10:00:00Z",
	lastUsedAt: "2026-10-12T11:00:00Z",
	running: 0,
	...over,
});
const request = {
	id: "req-1",
	name: "Field Kit",
	kind: "other",
	state: "asking",
	clientId: null,
	limits,
	through: "localhost:6474",
	returnsTo: "localhost",
	needsCode: false,
	nameInUse: false,
	askedAt: new Date().toISOString(),
	expiresAt: new Date(Date.now() + 300_000).toISOString(),
};
const list = {
	clients: [
		app({ running: 2 }),
		app({
			id: "app-2",
			name: "Release helper on the workshop machine",
			limits: { ...limits, level: "full-access" },
		}),
		app({
			id: "app-3",
			name: "Old Tool",
			state: "off",
			offReason: "unused",
			offAt: "2026-10-12T10:00:00Z",
		}),
	],
	requests: [request],
	startLimits: limits,
	addresses: {
		local: { state: "open", url: "http://localhost:6474/mcp" },
		https: { state: "none", url: null },
	},
};
const events = [
	{
		id: "e1",
		at: "2026-10-12T11:00:00Z",
		by: "app",
		what: "started",
		thread: { id: "t1", title: "Fix the flaky checkout test" },
		count: 1,
		reason: null,
	},
	{
		id: "e2",
		at: "2026-10-12T10:40:00Z",
		by: "app",
		what: "denied",
		thread: null,
		count: 3,
		reason: "above_level",
	},
	{
		id: "e3",
		at: "2026-10-12T10:00:00Z",
		by: "person",
		what: "connected",
		thread: null,
		count: 1,
		reason: null,
	},
];

async function fake(page: Page) {
	await page.route("**/api/tool-clients**", async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname.endsWith("/activity"))
			return route.fulfill({ json: { events, next: null } });
		if (pathname.includes("/sign-in/"))
			return route.fulfill({ json: { view: "answer", request } });
		return route.fulfill({ json: list });
	});
}

const SIZES = [
	[390, 844],
	[1280, 800],
] as const;

test("connected apps pictures", async ({ page }) => {
	test.setTimeout(180_000);
	mkdirSync("design-shots", { recursive: true });
	await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
	const shot = async (what: string, width: number) => {
		await page.waitForTimeout(1500);
		await page.screenshot({
			path: `design-shots/apps-${what}-after-${width}-dark.png`,
		});
	};
	try {
		for (const on of [false, true]) {
			await page.request.put("/api/previews/connected-apps", { data: { on } });
			if (on) await fake(page);
			for (const [width, height] of SIZES) {
				await page.setViewportSize({ width, height });
				await page.goto("/settings?tab=previews");
				await shot(on ? "settings-on" : "settings-off", width);
				if (width === 390) {
					await page.goto("/settings");
					await shot(on ? "settings-pages-on" : "settings-pages-off", width);
				}
			}
		}
		for (const [width, height] of SIZES) {
			await page.setViewportSize({ width, height });
			await page.goto("/settings?tab=apps");
			await shot("list", width);
			await page.goto("/settings?tab=apps&app=app-2");
			await shot("one-app", width);
			await page.goto("/connect/local/requests/req-1");
			await shot("approve", width);
		}
	} finally {
		await page.request.put("/api/previews/connected-apps", {
			data: { on: false },
		});
	}
});
