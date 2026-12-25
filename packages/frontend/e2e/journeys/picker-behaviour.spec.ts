// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:design

/**
 * The Picker's keyboard and focus contract on the design gallery (#1335, KIT1-2).
 * Titles carry `@behaviour:picker#<row>`. 1280×800 and 390×844 (touch) both run.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { openGallery } from "../steps/gallery";
import { visit } from "../steps/product";

const MODEL = [
	"Opus 5.5 Current",
	"Sonnet 5.5",
	"Haiku 5.5",
	"Fable 5.2",
	"GPT-6.1 Sol",
	"GPT-6.1 mini",
	"DeepSeek V4.1 Flash",
	"Qwen 4 Coder",
	"Kimi K3",
] as const;

const EFFORT = ["Low", "Medium", "High Current", "Max"] as const;

const MODE = [
	"Default Current",
	"Accept edits",
	"Auto",
	"Full access",
] as const;

const RAIL = [
	"Opus 5.5 Current",
	"Sonnet 5.5",
	"Haiku 5.5",
	"Fable 5.2",
] as const;

const CLAUDE = ["Opus 5.5", "Sonnet 5.5", "Haiku 5.5", "Fable 5.2"];
const CODEX = ["GPT-6.1 Sol", "GPT-6.1 mini"];
const OPENCODE = ["DeepSeek V4.1 Flash", "Qwen 4 Coder", "Kimi K3"];
const STARRED = ["Sonnet 5.5"];

type PickerId =
	"picker-model" | "picker-effort" | "picker-mode" | "picker-rail";

const PICKERS: Record<
	PickerId,
	{
		trigger: string;
		label: string;
		value: string;
		picked: string;
		names: readonly string[];
	}
> = {
	"picker-model": {
		trigger: "kit-picker-model",
		label: "Model",
		value: "Model: Opus 5.5",
		picked: "Model: Sonnet 5.5",
		names: MODEL,
	},
	"picker-effort": {
		trigger: "kit-picker-effort",
		label: "Effort",
		value: "Effort: High",
		picked: "Effort: Medium",
		names: EFFORT,
	},
	"picker-mode": {
		trigger: "kit-picker-mode",
		label: "Permission",
		value: "Permission: Default",
		picked: "Permission: Accept edits",
		names: MODE,
	},
	"picker-rail": {
		trigger: "kit-picker-rail",
		label: "Model",
		value: "Model: Opus 5.5",
		picked: "Model: Sonnet 5.5",
		names: RAIL,
	},
};

type FocusMark = { testId: string; label: string; role: string; text: string };

function pop(label: string) {
	return `[data-float="pop"][aria-label="${label}"]`;
}

async function openPicker(page: Page, id: PickerId) {
	const meta = PICKERS[id];
	const trigger = page
		.locator(`[data-kit-state="${id}"]`)
		.getByTestId(meta.trigger);
	await expect(trigger).toBeVisible();
	await trigger.evaluate((el) => {
		el.scrollIntoView({ block: "center", inline: "nearest" });
	});
	await trigger.click();
	const popup = page.locator(pop(meta.label));
	await expect(popup.locator('[role="listbox"]')).toBeVisible();
	await expect(popup.locator(":focus")).toHaveCount(1);
	return { trigger, popup, meta };
}

async function shut(page: Page, label: string) {
	await page.keyboard.press("Escape");
	await expect(page.locator(pop(label))).toHaveCount(0);
}

async function selected(popup: Locator, name: string) {
	const opt = popup.locator('[role="option"][aria-selected="true"]');
	await expect(opt).toHaveCount(1);
	await expect(opt).toHaveAccessibleName(name);
	return opt;
}

async function expectSelected(popup: Locator, name: string) {
	const opt = await selected(popup, name);
	const id = await opt.getAttribute("id");
	await expect(popup.locator('[role="listbox"]')).toHaveAttribute(
		"aria-activedescendant",
		id ?? "missing-option-id",
	);
}

async function walk(
	page: Page,
	popup: Locator,
	names: readonly string[],
	key: "ArrowDown" | "ArrowUp",
) {
	await selected(popup, names[0]);
	const next =
		key === "ArrowDown" ? [...names.slice(1), names[0]] : [...names].reverse();
	for (const name of next) {
		await page.keyboard.press(key);
		await expectSelected(popup, name);
	}
}

async function focusMark(page: Page): Promise<FocusMark> {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		return {
			testId: el?.getAttribute("data-testid") ?? "",
			label: el?.getAttribute("aria-label") ?? "",
			role: el?.getAttribute("role") ?? "",
			text: (el?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
		};
	});
}

async function focusInside(
	page: Page,
	hold?: (typeof HOME)[keyof typeof HOME],
) {
	return page.evaluate(async (expected) => {
		const read = (el: Element | null = document.activeElement) => ({
			testId: el?.getAttribute("data-testid") ?? "",
			role: el?.getAttribute("role") ?? "",
			inOption: Boolean(el?.closest("[role='option']")),
		});
		if (!expected) return read();

		// Keep the one-second deadline on the page clock, independent of trace transport.
		const deadline = performance.now() + 1000;
		for (;;) {
			const el = document.activeElement;
			const focus = read(el);
			if (performance.now() > deadline)
				throw new Error(
					`Focus missed its deadline at ${JSON.stringify(focus)}`,
				);
			if (
				el &&
				focus.testId === expected.testId &&
				focus.role === expected.role &&
				focus.inOption === expected.inOption
			) {
				await new Promise<void>((resolve, reject) => {
					const lost = () =>
						reject(new Error("Picker lost focus within one second"));
					el.addEventListener("blur", lost, { once: true });
					setTimeout(() => {
						el.removeEventListener("blur", lost);
						resolve();
					}, 1000);
				});
				return read();
			}
			await new Promise(requestAnimationFrame);
		}
	}, hold);
}

async function searchHome(page: Page, id: PickerId) {
	const { popup, meta } = await openPicker(page, id);
	await expect(popup.getByTestId("picker-search")).toBeFocused();
	expect(await focusInside(page)).toEqual({
		testId: "picker-search",
		role: "combobox",
		inOption: false,
	});
	await selected(popup, meta.names[0]);
	await shut(page, meta.label);
}

async function listHome(page: Page, id: PickerId) {
	const { popup, meta } = await openPicker(page, id);
	await expect
		.poll(async () => focusInside(page))
		.toEqual({ testId: "", role: "listbox", inOption: false });
	await selected(popup, meta.names[0]);
	await shut(page, meta.label);
}

async function arrows(page: Page, id: PickerId, key: "ArrowDown" | "ArrowUp") {
	const { popup, meta } = await openPicker(page, id);
	await walk(page, popup, meta.names, key);
	await shut(page, meta.label);
}

async function filters(page: Page) {
	const model = await openPicker(page, "picker-model");
	await page.keyboard.type("Haiku");
	await expect(model.popup.getByRole("option")).toHaveCount(1);
	await selected(model.popup, "Haiku 5.5");
	await shut(page, "Model");
	const rail = await openPicker(page, "picker-rail");
	await page.keyboard.type("Fable");
	await expect(rail.popup.getByRole("option")).toHaveCount(1);
	await selected(rail.popup, "Fable 5.2");
	await shut(page, "Model");
}

async function composingDown(page: Page, kind: "isComposing" | "keyCode229") {
	await page.evaluate((kind) => {
		const el = document.activeElement;
		if (!el) throw new Error("no focused element");
		const event = new KeyboardEvent("keydown", {
			key: "ArrowDown",
			code: "ArrowDown",
			bubbles: true,
			cancelable: true,
			isComposing: kind === "isComposing",
		});
		if (kind === "keyCode229") {
			Object.defineProperty(event, "keyCode", { get: () => 229 });
			Object.defineProperty(event, "which", { get: () => 229 });
		}
		el.dispatchEvent(event);
	}, kind);
}

async function ime(page: Page, id: PickerId) {
	const { trigger, popup, meta } = await openPicker(page, id);
	await selected(popup, meta.names[0]);
	await composingDown(page, "isComposing");
	await selected(popup, meta.names[0]);
	await composingDown(page, "keyCode229");
	await selected(popup, meta.names[0]);
	await expect(trigger).toHaveAccessibleName(meta.value);
	await shut(page, meta.label);
}

async function picks(page: Page, id: PickerId) {
	const { trigger, popup, meta } = await openPicker(page, id);
	await page.keyboard.press("ArrowDown");
	await expectSelected(popup, meta.names[1]);
	await page.keyboard.press("Enter");
	await expect(page.locator(pop(meta.label))).toHaveCount(0);
	await expect(trigger).toBeFocused();
	await expect(trigger).toHaveAccessibleName(meta.picked);
}

async function escapes(page: Page, id: PickerId) {
	const { trigger, popup, meta } = await openPicker(page, id);
	await page.keyboard.press("ArrowDown");
	await expectSelected(popup, meta.names[1]);
	await page.keyboard.press("Escape");
	await expect(page.locator(pop(meta.label))).toHaveCount(0);
	await expect(trigger).toBeFocused();
	await expect(trigger).toHaveAccessibleName(meta.value);
}

/** The gallery's tab stops on each side of a trigger, in document order. */
const NEIGHBOURS: Record<PickerId, { before: string; after: string }> = {
	"picker-model": { before: "kit-picker-locked", after: "kit-picker-effort" },
	"picker-effort": { before: "kit-picker-model", after: "kit-picker-rail" },
	"picker-rail": { before: "kit-picker-effort", after: "kit-picker-mode" },
	"picker-mode": { before: "kit-picker-rail", after: "tool-line" },
};

async function tabs(page: Page, id: PickerId, dir: 1 | -1) {
	const { trigger, meta } = await openPicker(page, id);
	await page.keyboard.press(dir === 1 ? "Tab" : "Shift+Tab");
	await expect(page.locator(pop(meta.label))).toHaveCount(0);
	await expect(trigger).toHaveAccessibleName(meta.value);
	const stop = NEIGHBOURS[id][dir === 1 ? "after" : "before"];
	// The gallery's next section starts with a line whose toggle has no name of its own.
	const at = await page.evaluate(() =>
		document.activeElement
			?.closest("[data-testid]")
			?.getAttribute("data-testid"),
	);
	expect(at).toBe(stop);
}

async function caretMid(page: Page, id: "picker-model" | "picker-rail") {
	const { popup } = await openPicker(page, id);
	const search = popup.getByTestId("picker-search");
	await search.fill("Haiku");
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("ArrowRight");
	await expect(search).toBeFocused();
	expect(
		await search.evaluate((el: HTMLInputElement) => [
			el.selectionStart,
			el.value,
		]),
	).toEqual([3, "Haiku"]);
	await shut(page, "Model");
}

async function rightControl(page: Page) {
	const { popup } = await openPicker(page, "picker-rail");
	const search = popup.getByTestId("picker-search");
	const control = popup.getByTestId("picker-row-control");
	await expect(search).toBeFocused();
	expect(
		await search.evaluate(
			(el: HTMLInputElement) => el.selectionStart === el.value.length,
		),
	).toBe(true);
	await page.keyboard.press("ArrowRight");
	await expect(control).toBeFocused();
	await expect(control).toHaveAccessibleName("Star Opus 5.5");
	await expect(control).toHaveAttribute("aria-keyshortcuts", "ArrowRight");
	await popup.locator('[role="listbox"]').focus();
	await page.keyboard.press("ArrowRight");
	await expect(control).toBeFocused();
	await expect(control).toHaveAccessibleName("Star Opus 5.5");
}

async function controlEnter(page: Page) {
	const { trigger, popup } = await openPicker(page, "picker-rail");
	const control = popup.getByTestId("picker-row-control");
	await page.keyboard.press("ArrowRight");
	await expect(control).toBeFocused();
	await expect(control).toHaveAttribute("aria-pressed", "false");
	await page.keyboard.press("Enter");
	await expect(control).toHaveAttribute("aria-pressed", "true");
	await expect(control).toHaveAccessibleName("Unstar Opus 5.5");
	await expect(control).toBeFocused();
	await expect(popup).toBeVisible();
	await expect(trigger).toHaveAccessibleName("Model: Opus 5.5");
}

async function controlBack(page: Page) {
	const { trigger, popup } = await openPicker(page, "picker-rail");
	const search = popup.getByTestId("picker-search");
	await page.keyboard.press("ArrowRight");
	await expect(popup.getByTestId("picker-row-control")).toBeFocused();
	await page.keyboard.press("ArrowLeft");
	await expect(search).toBeFocused();
	await selected(popup, "Opus 5.5 Current");
	await expect(trigger).toHaveAccessibleName("Model: Opus 5.5");
	await expect(popup).toBeVisible();
}

async function controlDown(page: Page) {
	const { popup } = await openPicker(page, "picker-rail");
	const search = popup.getByTestId("picker-search");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowDown");
	await expect(search).toBeFocused();
	await selected(popup, "Sonnet 5.5");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowUp");
	await expect(search).toBeFocused();
	await selected(popup, "Opus 5.5 Current");
}

async function leftRail(page: Page) {
	const { popup } = await openPicker(page, "picker-rail");
	const search = popup.getByTestId("picker-search");
	await expect(search).toBeFocused();
	expect(
		await search.evaluate((el: HTMLInputElement) => el.selectionStart),
	).toBe(0);
	await page.keyboard.press("ArrowLeft");
	const tile = popup.getByRole("tab", { name: "Claude Code", exact: true });
	await expect(tile).toBeFocused();
	await expect(tile).toHaveAttribute("aria-selected", "true");
}

async function expectTile(
	page: Page,
	popup: Locator,
	focus: string,
	selected: string,
	options: string[],
) {
	await expect(popup.locator(`[aria-label="${focus}"]`)).toBeFocused();
	await expect(
		popup.locator('[role="tab"][aria-selected="true"]'),
	).toHaveAttribute("aria-label", selected);
	await expect(popup.getByRole("option")).toHaveText(options);
	// Walking the rail never changes the choice, so the trigger names it on every tile.
	await expect(page.getByTestId("kit-picker-rail")).toHaveAccessibleName(
		"Model: Opus 5.5",
	);
	await expect(popup).toBeVisible();
}

async function railWalk(page: Page) {
	const { popup } = await openPicker(page, "picker-rail");
	await page.keyboard.press("ArrowLeft");
	await expectTile(page, popup, "Claude Code", "Claude Code", CLAUDE);
	// Add agent's gallery run is noop, so a step that reaches it keeps the shown
	// tile, the open list and the trigger. That is the visible "did not run".
	const steps: {
		key: "ArrowDown" | "ArrowUp";
		focus: string;
		selected: string;
		options: string[];
	}[] = [
		{ key: "ArrowUp", focus: "Starred", selected: "Starred", options: STARRED },
		{
			key: "ArrowDown",
			focus: "Claude Code",
			selected: "Claude Code",
			options: CLAUDE,
		},
		{ key: "ArrowDown", focus: "Codex", selected: "Codex", options: CODEX },
		{
			key: "ArrowDown",
			focus: "OpenCode",
			selected: "OpenCode",
			options: OPENCODE,
		},
		{
			key: "ArrowDown",
			focus: "Add agent",
			selected: "OpenCode",
			options: OPENCODE,
		},
		{
			key: "ArrowUp",
			focus: "OpenCode",
			selected: "OpenCode",
			options: OPENCODE,
		},
		{
			key: "ArrowDown",
			focus: "Add agent",
			selected: "OpenCode",
			options: OPENCODE,
		},
		{
			key: "ArrowDown",
			focus: "Starred",
			selected: "Starred",
			options: STARRED,
		},
		{
			key: "ArrowUp",
			focus: "Add agent",
			selected: "Starred",
			options: STARRED,
		},
		{
			key: "ArrowUp",
			focus: "OpenCode",
			selected: "OpenCode",
			options: OPENCODE,
		},
	];
	for (const step of steps) {
		await page.keyboard.press(step.key);
		await expectTile(page, popup, step.focus, step.selected, step.options);
	}
}

async function railRight(page: Page) {
	const { popup } = await openPicker(page, "picker-rail");
	const search = popup.getByTestId("picker-search");
	await popup.getByRole("tab", { name: "Starred", exact: true }).focus();
	await page.keyboard.press("ArrowRight");
	await expect(search).toBeFocused();
	await popup.getByRole("tab", { name: "Codex", exact: true }).focus();
	await page.keyboard.press("ArrowRight");
	await expect(search).toBeFocused();
	await popup.getByRole("button", { name: "Add agent", exact: true }).focus();
	await page.keyboard.press("ArrowRight");
	await expect(search).toBeFocused();
}

async function starExposed(page: Page) {
	const { popup } = await openPicker(page, "picker-rail");
	const stars = await popup
		.locator('[role="option"] [data-testid="model-star"]')
		.evaluateAll((els) =>
			els.map((el) => ({
				hidden: el.getAttribute("aria-hidden"),
				tab: el.getAttribute("tabindex"),
			})),
		);
	expect(stars).toEqual([
		{ hidden: "true", tab: "-1" },
		{ hidden: "true", tab: "-1" },
		{ hidden: "true", tab: "-1" },
		{ hidden: "true", tab: "-1" },
	]);
	expect(
		await popup
			.locator('[role="option"] [data-testid="picker-row-control"]')
			.count(),
	).toBe(0);
	const control = popup.getByTestId("picker-row-control");
	await expect(control).toHaveCount(1);
	await expect(control).toHaveAccessibleName("Star Opus 5.5");
	await expect(control).toHaveAttribute("aria-pressed", "false");
	await expect(control).toHaveAttribute("aria-keyshortcuts", "ArrowRight");
	await expect(
		popup.getByRole("option", { name: "Opus 5.5 Current", exact: true }),
	).toHaveCount(1);
	await page.keyboard.press("ArrowDown");
	await expect(control).toHaveAccessibleName("Unstar Sonnet 5.5");
	await expect(control).toHaveAttribute("aria-pressed", "true");
}

async function starKeyboard(page: Page) {
	const { trigger, popup } = await openPicker(page, "picker-rail");
	const control = popup.getByTestId("picker-row-control");
	await page.keyboard.press("ArrowRight");
	await expect(control).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(control).toHaveAttribute("aria-pressed", "true");
	await expect(control).toHaveAccessibleName("Unstar Opus 5.5");
	await page.keyboard.press("Space");
	await expect(control).toHaveAttribute("aria-pressed", "false");
	await expect(control).toHaveAccessibleName("Star Opus 5.5");
	await expect(popup).toBeVisible();
	await expect(trigger).toHaveAccessibleName("Model: Opus 5.5");
}

async function starClick(page: Page) {
	const { trigger, popup } = await openPicker(page, "picker-rail");
	const control = popup.getByTestId("picker-row-control");
	await expect(control).toHaveAttribute("aria-pressed", "false");
	await control.evaluate((el: HTMLButtonElement) => {
		el.click();
	});
	await expect(control).toHaveAttribute("aria-pressed", "true");
	await expect(control).toHaveAccessibleName("Unstar Opus 5.5");
	await expect(popup).toBeVisible();
	await expect(trigger).toHaveAccessibleName("Model: Opus 5.5");
}

async function starTap(page: Page, kind: "click" | "tap") {
	const { trigger, popup } = await openPicker(page, "picker-rail");
	const star = popup
		.locator('[role="option"][aria-selected="true"]')
		.getByTestId("model-star");
	if (kind === "tap") await star.tap();
	else await star.click();
	const control = popup.getByTestId("picker-row-control");
	await expect(control).toHaveAttribute("aria-pressed", "true");
	await expect(control).toHaveAccessibleName("Unstar Opus 5.5");
	await expect(popup).toBeVisible();
	await expect(trigger).toHaveAccessibleName("Model: Opus 5.5");
}

async function openFocus(page: Page) {
	await openGallery(page, "kit");
	await searchHome(page, "picker-model");
	await listHome(page, "picker-effort");
	await listHome(page, "picker-mode");
	await searchHome(page, "picker-rail");
}

async function down(page: Page) {
	await openGallery(page, "kit");
	await arrows(page, "picker-model", "ArrowDown");
	await arrows(page, "picker-effort", "ArrowDown");
	await arrows(page, "picker-mode", "ArrowDown");
	await arrows(page, "picker-rail", "ArrowDown");
}

async function up(page: Page) {
	await openGallery(page, "kit");
	await arrows(page, "picker-model", "ArrowUp");
	await arrows(page, "picker-effort", "ArrowUp");
	await arrows(page, "picker-mode", "ArrowUp");
	await arrows(page, "picker-rail", "ArrowUp");
}

async function typeFilters(page: Page) {
	await openGallery(page, "kit");
	await filters(page);
}

async function composing(page: Page) {
	await openGallery(page, "kit");
	await ime(page, "picker-model");
	await ime(page, "picker-effort");
	await ime(page, "picker-mode");
	await ime(page, "picker-rail");
}

async function enterPicks(page: Page) {
	await openGallery(page, "kit");
	await picks(page, "picker-model");
	await picks(page, "picker-effort");
	await picks(page, "picker-mode");
	await picks(page, "picker-rail");
}

async function escapeCloses(page: Page) {
	await openGallery(page, "kit");
	await escapes(page, "picker-model");
	await escapes(page, "picker-effort");
	await escapes(page, "picker-mode");
	await escapes(page, "picker-rail");
}

async function tabOut(page: Page) {
	await openGallery(page, "kit");
	await tabs(page, "picker-model", 1);
	await tabs(page, "picker-effort", 1);
	await tabs(page, "picker-mode", 1);
	await tabs(page, "picker-rail", 1);
}

async function shiftTabOut(page: Page) {
	await openGallery(page, "kit");
	await tabs(page, "picker-model", -1);
	await tabs(page, "picker-effort", -1);
	await tabs(page, "picker-mode", -1);
	await tabs(page, "picker-rail", -1);
}

async function caret(page: Page) {
	await openGallery(page, "kit");
	await caretMid(page, "picker-model");
	await caretMid(page, "picker-rail");
}

/** Where each Picker's focus goes on open: its search, or the list when it has none. */
const HOME = {
	search: { testId: "picker-search", role: "combobox", inOption: false },
	list: { testId: "", role: "listbox", inOption: false },
	// The agent control on touch: a phone's keyboard would cover the panel, so the panel takes focus.
	panel: { testId: "", role: "dialog", inOption: false },
};

type Reopened = { trigger: Locator; popup: Locator; home: keyof typeof HOME };

async function galleryPicker(
	page: Page,
	id: "picker-mode" | "picker-rail",
): Promise<Reopened> {
	await openGallery(page, "kit");
	const meta = PICKERS[id];
	const trigger = page
		.locator(`[data-kit-state="${id}"]`)
		.getByTestId(meta.trigger);
	await trigger.evaluate((el) => {
		el.scrollIntoView({ block: "center", inline: "nearest" });
	});
	return {
		trigger,
		popup: page.locator(pop(meta.label)),
		home: id === "picker-mode" ? "list" : "search",
	};
}

async function agentPicker(
	page: Page,
	home: "search" | "panel",
): Promise<Reopened> {
	for (const id of ["opencode", "claude-code"]) {
		const res = await page.request.post("/api/settings/harness/check", {
			data: { id },
		});
		expect(res.status(), await res.text()).toBe(200);
	}
	await visit(page, "/new?none=true");
	const trigger = page.getByTestId("agent-picker");
	await expect(trigger).toBeVisible();
	return {
		trigger,
		popup: page.getByTestId("agent-picker-list"),
		home,
	};
}

/** One whole open and close first, so the quick keys meet a loaded popup. */
async function openedOnce(page: Page, { trigger, home }: Reopened) {
	await trigger.click();
	await expect.poll(() => focusInside(page)).toEqual(HOME[home]);
}

/** Focus arrives within 1 s of the reopen, and is still there (not on the trigger) 1 s on. */
async function holdsFocus(page: Page, { trigger, popup, home }: Reopened) {
	expect(await focusInside(page, HOME[home])).toEqual(HOME[home]);
	await expect(popup).toHaveCount(1);
	await expect(trigger).not.toBeFocused();
}

async function quickKeys(
	page: Page,
	picker: Reopened,
	keys = ["Enter", "Tab", "Shift+Tab", "Enter"],
) {
	await openedOnce(page, picker);
	await page.keyboard.press("Escape");
	await expect(picker.popup).toHaveCount(0);
	await picker.trigger.focus();
	await expect(picker.trigger).toBeFocused();
	for (const key of keys) {
		await page.keyboard.press(key);
	}
	await holdsFocus(page, picker);
}

async function escapeThenReopen(
	page: Page,
	picker: Reopened,
	by: "click" | "tap",
) {
	await openedOnce(page, picker);
	await page.keyboard.press("Escape");
	await picker.trigger[by]();
	await holdsFocus(page, picker);
}

function desktop() {
	test("Enter, Tab, Shift+Tab, Enter with no waits on picker-mode puts focus on the list within 1 s and keeps it off the trigger, at 1280×800 @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await quickKeys(page, await galleryPicker(page, "picker-mode"));
	});
	test("Escape then an immediate click on picker-mode puts focus on the list within 1 s and keeps it off the trigger, at 1280×800 @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await escapeThenReopen(
			page,
			await galleryPicker(page, "picker-mode"),
			"click",
		);
	});
	test("Enter, Tab, Shift+Tab, Enter with no waits on picker-rail puts focus on the search within 1 s and keeps it off the trigger, at 1280×800 @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await quickKeys(page, await galleryPicker(page, "picker-rail"));
	});
	test("Escape then an immediate click on picker-rail puts focus on the search within 1 s and keeps it off the trigger, at 1280×800 @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await escapeThenReopen(
			page,
			await galleryPicker(page, "picker-rail"),
			"click",
		);
	});
	test("Enter, Tab, Shift+Tab, Enter with no waits on the /new agent picker puts focus on the search within 1 s and keeps it off the trigger, at 1280×800 @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await quickKeys(page, await agentPicker(page, "search"));
	});
	test("Escape then an immediate click on the /new agent picker puts focus on the search within 1 s and keeps it off the trigger, at 1280×800 @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await escapeThenReopen(page, await agentPicker(page, "search"), "click");
	});
	test("picker-model and picker-rail open on the search, picker-effort and picker-mode open on the list, and focus is never a row control, at 1280×800 @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await openFocus(page);
	});
	test("ArrowDown moves the highlight through every row and wraps to the first, at 1280×800, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#down", async ({
		page,
	}) => {
		await down(page);
	});
	test("ArrowUp moves the highlight to the last row and wraps back to the first, at 1280×800, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#up", async ({
		page,
	}) => {
		await up(page);
	});
	test("typing Haiku in picker-model highlights Haiku 5.5 alone, and typing Fable in picker-rail highlights Fable 5.2 alone, at 1280×800 @behaviour:picker#type-filters", async ({
		page,
	}) => {
		await typeFilters(page);
	});
	test("a composing ArrowDown (isComposing, then keyCode 229) leaves the highlight and the value unchanged, at 1280×800, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#ime", async ({
		page,
	}) => {
		await composing(page);
	});
	test("Enter on the next row picks Sonnet 5.5, Medium, Accept edits and Sonnet 5.5, closes, and returns focus to the trigger, at 1280×800 @behaviour:picker#enter-picks", async ({
		page,
	}) => {
		await enterPicks(page);
	});
	test("Escape closes without changing Opus 5.5, High, Default or Opus 5.5 and returns focus to the trigger, at 1280×800 @behaviour:picker#escape", async ({
		page,
	}) => {
		await escapeCloses(page);
	});
	test("Tab closes, picks nothing, and moves focus to the stop after the trigger, at 1280×800, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#tab", async ({
		page,
	}) => {
		await tabOut(page);
	});
	test("Shift+Tab closes, picks nothing, and moves focus to the stop before the trigger, at 1280×800, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#shift-tab", async ({
		page,
	}) => {
		await shiftTabOut(page);
	});
	test("Right at the end of the search, and Right from the list, focuses the outside star of Opus 5.5, at 1280×800 on picker-rail @behaviour:picker#right-control", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await rightControl(page);
	});
	test("Right with the caret mid-Haiku stays in the search and moves the caret from 2 to 3, at 1280×800, on picker-model and picker-rail @behaviour:picker#caret-mid", async ({
		page,
	}) => {
		await caret(page);
	});
	test("Enter on the outside star of Opus 5.5 toggles it to pressed, picks nothing and leaves the list open, at 1280×800 on picker-rail @behaviour:picker#control-enter", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await controlEnter(page);
	});
	test("Left from the outside star returns focus to the search on Opus 5.5, at 1280×800 on picker-rail @behaviour:picker#control-back", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await controlBack(page);
	});
	test("Down from the outside star returns to the search on Sonnet 5.5, and Up returns to Opus 5.5, at 1280×800 on picker-rail @behaviour:picker#control-down", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await controlDown(page);
	});
	test("Left at the caret start in the search focuses the selected Claude Code tile, at 1280×800 on picker-rail @behaviour:picker#left-rail", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await leftRail(page);
	});
	test("Down and Up walk Starred, Claude Code, Codex, OpenCode and Add agent, wrapping, and Down from OpenCode reaches Add agent without changing the shown tile, at 1280×800 on picker-rail @behaviour:picker#rail-walk", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await railWalk(page);
	});
	test("Right from Starred, Codex and Add agent focuses the search, at 1280×800 on picker-rail @behaviour:picker#rail-right", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await railRight(page);
	});
	test("the highlighted row's star is one ArrowRight toggle outside the options, aria-pressed follows Opus 5.5 then Sonnet 5.5, and the row icons are aria-hidden tabindex -1, at 1280×800 on picker-rail @behaviour:picker#star-exposed", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await starExposed(page);
	});
	test("Enter then Space on the outside toggle of Opus 5.5 each flip aria-pressed, pick nothing and leave the list open, at 1280×800 on picker-rail @behaviour:picker#star-keyboard", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await starKeyboard(page);
	});
	test("a click with no pointer or key before it toggles the outside star of Opus 5.5 from false to true exactly once, at 1280×800 on picker-rail @behaviour:picker#star-click", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await starClick(page);
	});
	test("a click on the visible star icon of Opus 5.5 toggles it to pressed and does not pick the row, at 1280×800 on picker-rail @behaviour:picker#star-tap", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await starTap(page, "click");
	});
}

function phone() {
	test("Enter, Tab, Shift+Tab, Enter with no waits on picker-mode puts focus on the list within 1 s and keeps it off the trigger, at 390×844 with touch @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await quickKeys(page, await galleryPicker(page, "picker-mode"));
	});
	test("Escape then an immediate tap on picker-mode puts focus on the list within 1 s and keeps it off the trigger, at 390×844 with touch @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await escapeThenReopen(
			page,
			await galleryPicker(page, "picker-mode"),
			"tap",
		);
	});
	test("Enter, Tab, Shift+Tab, Enter with no waits on picker-rail puts focus on the search within 1 s and keeps it off the trigger, at 390×844 with touch @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await quickKeys(page, await galleryPicker(page, "picker-rail"));
	});
	test("Escape then an immediate tap on picker-rail puts focus on the search within 1 s and keeps it off the trigger, at 390×844 with touch @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await escapeThenReopen(
			page,
			await galleryPicker(page, "picker-rail"),
			"tap",
		);
	});
	test("Enter, Escape, Enter with no waits on the /new agent picker puts focus on the panel within 1 s and keeps it off the trigger, at 390×844 with touch @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await quickKeys(page, await agentPicker(page, "panel"), [
			"Enter",
			"Escape",
			"Enter",
		]);
	});
	test("Escape then an immediate tap on the /new agent picker puts focus on the panel within 1 s and keeps it off the trigger, at 390×844 with touch @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await escapeThenReopen(page, await agentPicker(page, "panel"), "tap");
	});
	test("picker-model and picker-rail open on the search, picker-effort and picker-mode open on the list, and focus is never a row control, at 390×844 with touch @behaviour:picker#open-focus", async ({
		page,
	}) => {
		await openFocus(page);
	});
	test("ArrowDown moves the highlight through every row and wraps to the first, at 390×844 with touch, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#down", async ({
		page,
	}) => {
		await down(page);
	});
	test("ArrowUp moves the highlight to the last row and wraps back to the first, at 390×844 with touch, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#up", async ({
		page,
	}) => {
		await up(page);
	});
	test("typing Haiku in picker-model highlights Haiku 5.5 alone, and typing Fable in picker-rail highlights Fable 5.2 alone, at 390×844 with touch @behaviour:picker#type-filters", async ({
		page,
	}) => {
		await typeFilters(page);
	});
	test("a composing ArrowDown (isComposing, then keyCode 229) leaves the highlight and the value unchanged, at 390×844 with touch, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#ime", async ({
		page,
	}) => {
		await composing(page);
	});
	test("Enter on the next row picks Sonnet 5.5, Medium, Accept edits and Sonnet 5.5, closes, and returns focus to the trigger, at 390×844 with touch @behaviour:picker#enter-picks", async ({
		page,
	}) => {
		await enterPicks(page);
	});
	test("Escape closes without changing Opus 5.5, High, Default or Opus 5.5 and returns focus to the trigger, at 390×844 with touch @behaviour:picker#escape", async ({
		page,
	}) => {
		await escapeCloses(page);
	});
	test("Tab closes, picks nothing, and moves focus to the stop after the trigger, at 390×844 with touch, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#tab", async ({
		page,
	}) => {
		await tabOut(page);
	});
	test("Shift+Tab closes, picks nothing, and moves focus to the stop before the trigger, at 390×844 with touch, on picker-model, picker-effort, picker-mode and picker-rail @behaviour:picker#shift-tab", async ({
		page,
	}) => {
		await shiftTabOut(page);
	});
	test("Right at the end of the search, and Right from the list, focuses the outside star of Opus 5.5, at 390×844 with touch on picker-rail @behaviour:picker#right-control", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await rightControl(page);
	});
	test("Right with the caret mid-Haiku stays in the search and moves the caret from 2 to 3, at 390×844 with touch, on picker-model and picker-rail @behaviour:picker#caret-mid", async ({
		page,
	}) => {
		await caret(page);
	});
	test("Enter on the outside star of Opus 5.5 toggles it to pressed, picks nothing and leaves the list open, at 390×844 with touch on picker-rail @behaviour:picker#control-enter", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await controlEnter(page);
	});
	test("Left from the outside star returns focus to the search on Opus 5.5, at 390×844 with touch on picker-rail @behaviour:picker#control-back", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await controlBack(page);
	});
	test("Down from the outside star returns to the search on Sonnet 5.5, and Up returns to Opus 5.5, at 390×844 with touch on picker-rail @behaviour:picker#control-down", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await controlDown(page);
	});
	test("Left at the caret start in the search focuses the selected Claude Code tile, at 390×844 with touch on picker-rail @behaviour:picker#left-rail", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await leftRail(page);
	});
	test("Down and Up walk Starred, Claude Code, Codex, OpenCode and Add agent, wrapping, and Down from OpenCode reaches Add agent without changing the shown tile, at 390×844 with touch on picker-rail @behaviour:picker#rail-walk", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await railWalk(page);
	});
	test("Right from Starred, Codex and Add agent focuses the search, at 390×844 with touch on picker-rail @behaviour:picker#rail-right", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await railRight(page);
	});
	test("the highlighted row's star is one ArrowRight toggle outside the options, aria-pressed follows Opus 5.5 then Sonnet 5.5, and the row icons are aria-hidden tabindex -1, at 390×844 with touch on picker-rail @behaviour:picker#star-exposed", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await starExposed(page);
	});
	test("Enter then Space on the outside toggle of Opus 5.5 each flip aria-pressed, pick nothing and leave the list open, at 390×844 with touch on picker-rail @behaviour:picker#star-keyboard", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await starKeyboard(page);
	});
	test("a click with no pointer or key before it toggles the outside star of Opus 5.5 from false to true exactly once, at 390×844 with touch on picker-rail @behaviour:picker#star-click", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await starClick(page);
	});
	test("a tap on the visible star icon of Opus 5.5 toggles it to pressed and does not pick the row, at 390×844 with touch on picker-rail @behaviour:picker#star-tap", async ({
		page,
	}) => {
		await openGallery(page, "kit");
		await starTap(page, "tap");
	});
}

test.describe("1280×800", () => {
	test.use({ viewport: { width: 1280, height: 800 } });
	desktop();
});

test.describe("390×844", () => {
	test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
	phone();
});
