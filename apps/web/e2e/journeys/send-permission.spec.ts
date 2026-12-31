// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

/**
 * The permission the message box shows is the one its thread runs at: while the person's settings
 * still load it names no level, and a fork shows the level it takes from its source thread.
 */
import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { startChat, visit, waitForRun } from "../steps/product";

const AGENT = "claude-code";
const NAMES = {
	supervised: "Permission: Ask always",
	"full-access": "Permission: Full access",
} as const;
type Level = keyof typeof NAMES;

async function defaultLevel(page: Page, level: Level) {
	await page.request.post("/api/settings/harness/check", {
		data: { id: AGENT },
	});
	const res = await page.request.patch("/api/settings/harness", {
		data: { harness: AGENT, accessLevels: { [AGENT]: level } },
	});
	expect(res.ok(), await res.text()).toBe(true);
}

/** Every permission name the page has drawn since it opened, each change once. */
async function recordNames(page: Page) {
	await page.addInitScript(() => {
		const drawn: string[] = [];
		Object.assign(window, { drawnPermissions: drawn });
		new MutationObserver(() => {
			const name = document
				.querySelector('[data-testid="access-chip"]')
				?.getAttribute("aria-label");
			if (name && name !== drawn.at(-1)) drawn.push(name);
		}).observe(document, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["aria-label"],
		});
	});
	return () =>
		page.evaluate(
			() =>
				(window as typeof window & { drawnPermissions: string[] })
					.drawnPermissions,
		);
}

/** Holds the settings read until the returned function runs. */
async function holdSettings(page: Page) {
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(
		(url) => url.pathname === "/api/settings/harness",
		async (route) => {
			if (route.request().method() === "GET") await held;
			await route.fallback();
		},
	);
	return release;
}

/** The level the server keeps for the thread now open, which is what its run was given. */
async function openThreadLevel(page: Page) {
	await expect(page).toHaveURL(/\/threads\/[^/?]+/);
	const id = new URL(page.url()).pathname.split("/").at(-1) as string;
	const res = await page.request.get(`/api${threadPath(id)}`);
	return ((await res.json()) as { accessLevel: string }).accessLevel;
}

test.beforeEach(async ({ page, agents }) => {
	agents.install(["claude-agent-acp"], "claude");
	await page.request.delete("/api/drafts/new%3Ahome");
});

test("while the settings load the box names no level, Enter waits and sends once at the saved level, and Send is off", async ({
	page,
}) => {
	await defaultLevel(page, "full-access");
	const names = await recordNames(page);
	const release = await holdSettings(page);
	const starts: { accessLevel?: string }[] = [];
	page.on("request", (r) => {
		if (r.method() === "POST" && new URL(r.url()).pathname === "/api/threads")
			starts.push(r.postDataJSON());
	});
	await visit(page, "/new?none=true");
	const box = page.getByTestId("composer-input");
	await box.fill("Rename retryOnce to retry");
	await expect(page.getByTestId("access-chip")).toBeVisible();
	await expect(page.getByTestId("composer-send")).toBeDisabled();
	await box.press("Enter");
	await expect(
		page.getByTestId("composer-box").locator('[data-ring="busy"]'),
	).toHaveCount(1);
	expect(starts).toEqual([]);

	release();
	expect(await openThreadLevel(page)).toBe("full-access");
	expect(starts.map((s) => s.accessLevel)).toEqual(["full-access"]);
	expect((await names()).slice(0, 2)).toEqual([
		"Permission: Loading",
		NAMES["full-access"],
	]);
});

test("a click on Send once the settings load sends at the level then shown", async ({
	page,
}) => {
	await defaultLevel(page, "full-access");
	const release = await holdSettings(page);
	await visit(page, "/new?none=true");
	await page.getByTestId("composer-input").fill("Rename retryOnce to retry");
	const send = page.getByTestId("composer-send");
	await expect(send).toBeDisabled();
	release();
	await expect(send).toBeEnabled();
	await expect(page.getByTestId("access-chip")).toHaveAccessibleName(
		NAMES["full-access"],
	);
	await send.click();
	expect(await openThreadLevel(page)).toBe("full-access");
});

test("a level picked while the settings load is the one sent", async ({
	page,
}) => {
	await defaultLevel(page, "full-access");
	const release = await holdSettings(page);
	await visit(page, "/new?none=true");
	const box = page.getByTestId("composer-input");
	await box.fill("Rename retryOnce to retry");
	await box.press("Shift+Tab");
	await expect(page.getByTestId("access-chip")).toHaveAccessibleName(
		NAMES.supervised,
	);
	await box.press("Enter");
	release();
	expect(await openThreadLevel(page)).toBe("supervised");
});

for (const [source, byDefault] of [
	["full-access", "supervised"],
	["supervised", "full-access"],
] as const)
	test(`a fork of a ${source} thread shows and runs at ${source} while the default is ${byDefault}`, async ({
		page,
	}) => {
		await defaultLevel(page, source);
		const id = await startChat(page, "Rename retryOnce to retry", AGENT);
		await waitForRun(
			page,
			id,
			(r) => r.status === "completed",
			"the source thread to finish",
		);
		await defaultLevel(page, byDefault);
		await visit(page, `/threads/${id}`);
		await page.getByRole("main").getByTestId("thread-menu").click();
		await page.getByRole("menuitem", { name: "Fork here" }).click();
		await expect(page).toHaveURL(/\/new\?/);
		await expect(page.getByTestId("carry-line")).toBeVisible();
		await expect(page.getByTestId("access-chip")).toHaveAccessibleName(
			NAMES[source],
		);
		const box = page.getByTestId("composer-input");
		await box.fill("Carry on");
		await box.press("Enter");
		await expect(page).not.toHaveURL(new RegExp(id));
		expect(await openThreadLevel(page)).toBe(source);
	});
