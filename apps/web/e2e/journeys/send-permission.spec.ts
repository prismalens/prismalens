// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

/**
 * The permission the message box shows is the one its thread runs at: while the person's settings
 * still load it names no level, and a fork shows the level it takes from its source thread.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import { startChat, visit, waitForRun } from "../steps/product";
import { forgetLevel } from "../steps/stack-rows";

const AGENT = "claude-code";
const NAMES = {
	supervised: "Permission: Ask always",
	"full-access": "Permission: Full access",
} as const;
type Level = keyof typeof NAMES;

async function defaultLevel(page: Page, level: Level | null) {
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

test("a fork of a thread with no stored level shows and runs at its own sign-in's level, not the default sign-in's", async ({
	page,
}) => {
	const workspace = process.env.PRISMALENS_E2E_WORKSPACE_DIR;
	if (!workspace) throw new Error("The journey needs its own stack workspace");
	const claudeMode = (folder: string, defaultMode: string) => {
		mkdirSync(folder, { recursive: true });
		const file = join(folder, "settings.json");
		writeFileSync(file, JSON.stringify({ permissions: { defaultMode } }));
		return file;
	};
	const wide = claudeMode(
		join(workspace, "fake-agent-state", "external", ".claude"),
		"bypassPermissions",
	);
	try {
		await defaultLevel(page, null);
		const made = await page.request.post("/api/settings/agent-instances", {
			data: { harness: AGENT, label: "Work" },
		});
		expect(made.ok(), await made.text()).toBe(true);
		const login = (await made.json()) as { id: string; home: string };
		claudeMode(login.home, "default");
		const started = await page.request.post("/api/threads", {
			data: {
				subject: { kind: "none" },
				text: "Rename retryOnce to retry",
				harness: AGENT,
				agentInstance: login.id,
			},
		});
		expect(started.ok(), await started.text()).toBe(true);
		const { threadId: id } = (await started.json()) as { threadId: string };
		await waitForRun(
			page,
			id,
			(r) => r.status === "completed",
			"the source thread to finish",
		);
		forgetLevel(id);

		await visit(page, "/new?none=true");
		await expect(page.getByTestId("access-chip")).toHaveAccessibleName(
			NAMES["full-access"],
		);
		await visit(page, `/threads/${id}`);
		await page.getByRole("main").getByTestId("thread-menu").click();
		await page.getByRole("menuitem", { name: "Fork here" }).click();
		await expect(page.getByTestId("carry-line")).toBeVisible();
		await expect(page.getByTestId("access-chip")).toHaveAccessibleName(
			NAMES.supervised,
		);
		const box = page.getByTestId("composer-input");
		await box.fill("Carry on");
		await box.press("Enter");
		await expect(page).not.toHaveURL(/\/new\?/);
		expect(await openThreadLevel(page)).toBe("supervised");
	} finally {
		rmSync(wide, { force: true });
	}
});

for (const by of ["Ctrl or Cmd+Enter", "a click"] as const)
	test(`a schedule saved by ${by} waits for the settings, shows the saved level before it is made, and its run takes that level`, async ({
		page,
	}) => {
		await defaultLevel(page, "full-access");
		const names = await recordNames(page);
		const release = await holdSettings(page);
		const saves: { accessLevel: string | null }[] = [];
		page.on("request", (r) => {
			if (
				r.method() === "POST" &&
				new URL(r.url()).pathname === "/api/schedules"
			)
				saves.push(r.postDataJSON());
		});
		const name = `Permission by ${by} ${Date.now()}`;
		await visit(page, "/settings?tab=triggers");
		await page.getByTestId("new-schedule").click();
		const dialog = page.getByTestId("schedule-form");
		await dialog.getByLabel("Name").fill(name);
		const box = dialog.getByTestId("composer-input");
		await box.fill("Summarise what changed this week");
		const save = dialog.getByRole("button", { name: "Create schedule" });
		// The agent is filled in from its own read, so only the settings are missing.
		await expect(dialog.getByText("Pick an agent")).toHaveCount(0);
		await expect(dialog.getByTestId("access-chip")).toBeVisible();
		await expect(save).toBeDisabled();
		// The keys save nothing yet either: the form stays open with what was typed.
		if (by !== "a click") await box.press("ControlOrMeta+Enter");
		await expect(dialog.getByLabel("Name")).toHaveValue(name);
		expect(saves).toEqual([]);

		release();
		await expect(save).toBeEnabled();
		if (by === "a click") await save.click();
		else await box.press("ControlOrMeta+Enter");
		await expect(dialog).toBeHidden();
		expect(saves.map((s) => s.accessLevel)).toEqual([null]);
		expect((await names()).slice(0, 2)).toEqual([
			"Permission: Loading",
			NAMES["full-access"],
		]);

		const list = (await (await page.request.get("/api/schedules")).json()) as {
			schedules: { id: string; name: string }[];
		};
		const id = list.schedules.find((s) => s.name === name)?.id;
		const ran = await page.request.post(`/api/schedules/${id}/run`);
		expect(ran.ok(), await ran.text()).toBe(true);
		const tick = (await ran.json()) as { run: { id: string } };
		const threadId = tick.run.id;
		await waitForRun(
			page,
			threadId,
			(r) => r.status === "completed",
			"the schedule's run to finish",
		);
		const run = await page.request.get(`/api${threadPath(threadId)}`);
		expect(((await run.json()) as { accessLevel: string }).accessLevel).toBe(
			"full-access",
		);
		await page.request.delete(`/api/schedules/${id}`);
	});
