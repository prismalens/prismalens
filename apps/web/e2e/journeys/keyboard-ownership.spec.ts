// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread

import { expect, type Page } from "@playwright/test";
import type { CanonicalEvent } from "@prismalens/wire";
import { threadPath } from "@prismalens/wire/thread-paths";
import { test } from "../steps/fixtures";
import {
	hideQueryDevtools,
	RUN_ID,
	serveChat,
	THREAD_ID,
} from "./live-stream-fixtures";

const ANSWER = "The replica was two minutes behind.";
const answer: CanonicalEvent = {
	kind: "agent_step",
	runId: RUN_ID,
	branchId: "main",
	path: [],
	seq: 1,
	ts: "2026-11-26T05:00:00.000Z",
	label: "agent",
	text: ANSWER,
	toolCalls: [],
};

/** The remaps this browser's account saved before it opened. */
async function serveRemaps(page: Page, keys: Record<string, string>) {
	const saved: unknown[] = [];
	await page.route(
		(url) => url.pathname === "/api/settings/shortcuts",
		(route) => {
			if (route.request().method() === "GET")
				return route.fulfill({ json: { keys } });
			saved.push(route.request().postDataJSON());
			return route.fulfill({ json: route.request().postDataJSON() });
		},
	);
	return saved;
}

test("a selection is quoted by the remapped keys, and no longer by the old ones", async ({
	page,
}) => {
	await hideQueryDevtools(page);
	await serveRemaps(page, { "selection.quote": "Mod+J" });
	await serveChat(page, [answer]);
	const loaded = page.waitForResponse("**/api/settings/shortcuts");
	await page.goto(threadPath(THREAD_ID));
	await loaded;
	const said = page.getByTestId("transcript").getByText(ANSWER);
	await expect(said).toBeVisible({ timeout: 15_000 });
	const quote = page.getByTestId("composer-quote");
	await said.selectText();
	await page.keyboard.press("ControlOrMeta+l");
	await page.waitForTimeout(300);
	await expect(quote).toHaveCount(0);
	await said.selectText();
	await page.keyboard.press("ControlOrMeta+j");
	await expect(quote).toHaveCount(1);
	await expect(quote).toContainText(ANSWER);
});

test("Settings and ? list the ask and compare keys as fixed, beside a remap that already took one", async ({
	page,
}) => {
	await hideQueryDevtools(page);
	const saved = await serveRemaps(page, { "selection.quote": "Alt+Y" });
	await page.goto("/settings?tab=shortcuts");
	const listed = [
		["ask-approve", "Approve the agent's ask", "AltY"],
		["ask-decline", "Decline the agent's ask", "AltN"],
		["diff-compare", "Choose what the Changes pane compares", "C"],
	] as const;
	const row = (id: string) => page.getByTestId(`shortcut-${id}`);
	await expect(row("selection.quote").locator("kbd")).toHaveText(["Alt", "Y"], {
		timeout: 15_000,
	});
	const shown = await Promise.all(
		listed.map(async ([id, label]) => [
			id,
			await row(id).getByText(label, { exact: true }).first().textContent(),
			(await row(id).locator("kbd").allTextContents()).join(""),
		]),
	);
	expect(shown).toEqual(listed);
	await expect(
		page.locator(
			listed.map(([id]) => `[data-testid="shortcut-${id}-remap"]`).join(),
		),
	).toHaveCount(0);

	await page.getByTestId("shortcut-selection.quote-remap").click();
	await page.keyboard.press("Alt+n");
	await expect(row("selection.quote").getByRole("alert")).toHaveText(
		"Alt+N already does Decline the agent's ask. Try another key.",
	);
	await page.keyboard.press("ControlOrMeta+j");
	await expect(row("selection.quote").locator("kbd")).toHaveText(["Ctrl", "J"]);
	expect(saved).toEqual([{ keys: { "selection.quote": "Mod+J" } }]);

	await page.getByTestId("shortcuts-search").blur();
	await page.keyboard.press("?");
	const sheet = page.getByTestId("shortcut-sheet");
	await expect(sheet).toBeVisible();
	const text = await sheet.textContent();
	expect(listed.filter(([, label]) => !text?.includes(label))).toEqual([]);
});

for (const [name, key] of [
	["isComposing", { isComposing: true }],
	["only key code 229", { isComposing: false }],
] as const)
	test(`the Escape that cancels a composition (${name}) leaves the dialog and its words`, async ({
		page,
	}) => {
		await hideQueryDevtools(page);
		await serveChat(page, [answer]);
		await page.goto(threadPath(THREAD_ID));
		await expect(page.getByTestId("transcript").getByText(ANSWER)).toBeVisible({
			timeout: 15_000,
		});
		await page.getByRole("main").getByTestId("thread-menu").click();
		await page.getByTestId("menu-rename").click();
		const dialog = page.getByRole("dialog");
		const field = dialog.getByRole("textbox");
		await expect(field).toBeFocused();
		await field.fill("half typed");
		const cdp = await page.context().newCDPSession(page);
		if (key.isComposing)
			await cdp.send("Input.imeSetComposition", {
				text: "に",
				selectionStart: 1,
				selectionEnd: 1,
			});
		await cdp.send("Input.dispatchKeyEvent", {
			type: "rawKeyDown",
			key: "Escape",
			code: "Escape",
			windowsVirtualKeyCode: 229,
		});
		await page.waitForTimeout(300);
		await expect(dialog).toBeVisible();
		await expect(field).toHaveValue(/^half typed/);
		if (key.isComposing)
			await cdp.send("Input.imeSetComposition", {
				text: "",
				selectionStart: 0,
				selectionEnd: 0,
			});
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
	});
