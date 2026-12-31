// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings/agents

import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";

/**
 * Updating PrismaLens's copy of an agent: the mark in the list, the agent's
 * page, Update, then Roll back. Served from fixtures, with the bodies captured.
 */

const opencode = (version: string) => ({
	id: "opencode",
	label: "OpenCode",
	binary: "opencode",
	cliBinary: "opencode",
	installed: true,
	runnable: true,
	install: "npm i -g opencode-ai",
	loginHint: "",
	tested: null,
	defaultModel: null,
	localDefault: { permission: null },
	modelVia: "acp",
	envModel: null,
	windowsOnlyPath: null,
	configDir: null,
	providerKeys: [],
	envVars: [],
	models: { source: "catalogue", asOf: "2026-10-23T00:00:00Z", entries: [] },
	checked: null,
	readiness: {
		ready: true,
		shared: false,
		state: "ready",
		missing: null,
		binary: { source: "managed", version, path: "/pl/agents/bin/opencode" },
		adapter: null,
	},
});

async function serve(page: Page) {
	const sent: [string, unknown][] = [];
	let active = "1.19.6";
	let previous: string | null = null;
	const answer = (path: string, body: () => unknown) =>
		page.route(
			(url) => url.pathname === `/api${path}`,
			(route) => {
				if (/\/(apply|rollback)$/.test(path))
					sent.push([path, route.request().postDataJSON()]);
				return route.fulfill({ json: body() });
			},
		);
	await answer("/settings/harnesses", () => ({
		harnesses: [opencode(active)],
		instances: [],
		selection: {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		},
	}));
	await answer("/settings/harness", () => ({
		harness: "auto",
		canEditRuntime: true,
	}));
	await answer("/agents/managed/status", () => ({ jobs: [], offer: null }));
	await answer("/agents/managed/program", () => ({
		cli: { active, previous, sizeOnDisk: 150_000_000 },
		adapter: null,
	}));
	await answer("/agents/updates/list", () => ({
		rows: [
			{
				agent: "opencode",
				target: "cli",
				active,
				update: active === "1.19.6" ? { version: "1.20.0" } : null,
				needsApp: null,
				rollback: active === "1.20.0" ? { active, previous } : null,
			},
		],
	}));
	await answer("/agents/updates/apply", () => {
		[active, previous] = ["1.20.0", active];
		return { agent: "opencode", target: "cli", version: active, id: "run" };
	});
	await answer("/agents/managed/rollback", () => {
		[active, previous] = [previous ?? active, active];
		return {};
	});
	return { sent };
}

async function noSidewaysScroll(page: Page) {
	const widths = await page.evaluate(() => [
		document.documentElement.scrollWidth,
		document.documentElement.clientWidth,
	]);
	expect(widths[0]).toBe(widths[1]);
}

async function updateAndRollBack(
	page: Page,
	use: (target: Locator) => Promise<void>,
	measure: () => Promise<void>,
) {
	const { sent } = await serve(page);
	await page.goto("/settings?tab=agent");
	const mark = page.getByTestId("harness-update-opencode");
	await expect(mark).toHaveText("Update available", { timeout: 15_000 });
	await measure();

	await use(page.getByTestId("harness-row-opencode").getByRole("link").first());
	const detail = page.getByTestId("agent-detail");
	await expect(detail.getByText("OpenCode 1.20.0 is available.")).toBeVisible();
	await measure();

	await use(detail.getByRole("button", { name: "Update OpenCode 1.20.0" }));
	const back = detail.getByRole("button", { name: "Roll back to 1.19.6" });
	await expect(back).toBeVisible();
	await expect(detail.getByText("OpenCode 1.20.0 is available.")).toHaveCount(
		0,
	);
	await measure();

	await use(back);
	await expect(detail.getByText("OpenCode 1.20.0 is available.")).toBeVisible();
	expect(sent).toEqual([
		[
			"/agents/updates/apply",
			{ agent: "opencode", target: "cli", version: "1.20.0" },
		],
		[
			"/agents/managed/rollback",
			{
				agent: "opencode",
				target: "cli",
				expected: { active: "1.20.0", previous: "1.19.6" },
			},
		],
	]);
}

const click = (target: Locator) => target.click();
const enter = async (target: Locator) => {
	await target.focus();
	await expect(target).toBeFocused();
	await target.press("Enter");
};

test.describe("Agent updates", () => {
	test("updates and rolls back an agent's copy by pointer", async ({
		page,
	}) => {
		await updateAndRollBack(page, click, async () => {});
	});

	test("updates and rolls back an agent's copy by keyboard", async ({
		page,
	}) => {
		await updateAndRollBack(page, enter, async () => {});
	});

	test("updates and rolls back at 390 px with no sideways scroll", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await updateAndRollBack(page, click, () => noSidewaysScroll(page));
	});
});
