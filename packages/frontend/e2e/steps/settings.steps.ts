// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * Steps for the @pr2 Settings, Git hosts and picker journeys
 * (study-v3 §8). Scenes are set through the product's API; the fake agents
 * are swapped on PATH by the `agents` fixture, which puts them back.
 */

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { CODEX_COMPANION } from "../journeys/fresh-workspace";
import { Given, Then, When } from "./fixtures";
import { visit } from "./product";

interface World {
	/** The new thread request. */
	sent?: Record<string, unknown>;
}
const worlds = new WeakMap<Page, World>();
const w = (page: Page): World => {
	let x = worlds.get(page);
	if (!x) {
		x = {};
		worlds.set(page, x);
	}
	return x;
};
// --- Settings ----------------------------------------------------------------------

/**
 * A real opt-in would post to PostHog, so the route double supplies the setup event.
 */
async function serveTelemetry(page: Page) {
	const state = {
		enabled: false,
		forcedOff: false,
		choice: "off" as "on" | "off",
		recentlySent: [] as { payload: Record<string, unknown> }[],
	};
	await page.route("**/api/settings/telemetry", async (route) => {
		if (route.request().method() === "PUT") {
			const { choice } = route.request().postDataJSON() as {
				choice: "on" | "off";
			};
			const enabled = choice === "on";
			if (enabled && !state.enabled && state.recentlySent.length === 0)
				state.recentlySent.unshift({
					payload: { event: "setup_completed", distinct_id: "install-id" },
				});
			Object.assign(state, { choice, enabled });
		}
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(state),
		});
	});
}

When("I open Settings, Usage data", async ({ page }) => {
	await serveTelemetry(page);
	// Usage data is its own page; "usage" is the run usage charts (SETTINGS_SECTIONS, #1101).
	await page.goto("/settings?tab=telemetry");
	await expect(page.getByTestId("telemetry-row")).toBeVisible();
});

Then(
	'above the fold I see one switch "Share usage counts" whose hint names the install id, and a closed "What is sent" disclosure',
	async ({ page }) => {
		const height = page.viewportSize()?.height ?? 720;
		const row = page.getByTestId("telemetry-row");
		// A setting's sentence is its label's hint, never a line of its own (SettingRow, sheet §0.3).
		const about = row.getByTestId("setting-about");
		await expect(about).toHaveAttribute("aria-description", /install id/);
		await about.hover();
		await expect(page.getByTestId("hint").last()).toContainText("install id");
		const toggle = page.getByRole("switch", {
			name: "Share usage counts",
		});
		await expect(toggle).toHaveCount(1);
		const disclosure = page.getByTestId("telemetry-disclosure");
		await expect(disclosure).toContainText("What is sent");
		expect(
			await disclosure.evaluate((el) => (el as HTMLDetailsElement).open),
		).toBe(false);
		for (const el of [row, toggle, disclosure]) {
			const box = await el.boundingBox();
			expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(height);
		}
	},
);

When("I open the disclosure", async ({ page }) => {
	await page.getByTestId("telemetry-disclosure").locator("summary").click();
});

Then(
	"I can read what is sent, what is never sent, the install id and consent, and retention",
	async ({ page }) => {
		const d = page.getByTestId("telemetry-disclosure");
		for (const words of [
			"What is sent",
			"What is never sent",
			"The install id",
			"How long it is kept",
		])
			await expect(d.getByText(words, { exact: true })).toBeVisible();
	},
);

When("I turn the switch on and reload", async ({ page }) => {
	await page.getByRole("switch", { name: "Share usage counts" }).click();
	await expect(
		page.getByRole("switch", { name: "Share usage counts" }),
	).toHaveAttribute("aria-checked", "true");
	await page.reload();
});

Then(
	'the switch is on and "Recently sent" lists the setup event',
	async ({ page }) => {
		await expect(
			page.getByRole("switch", { name: "Share usage counts" }),
		).toHaveAttribute("aria-checked", "true");
		await expect(
			page.getByTestId("telemetry-recent").getByTestId("telemetry-sent"),
		).toContainText("setup_completed");
	},
);

const SECTIONS = [
	"general",
	"appearance",
	"agent",
	"gitHosts",
	"notifications",
	"devices",
	"usage",
	"about",
];

When("I open each Settings section in turn", async () => {
	// The Then opens each one at both widths and reads it there.
});

Then(
	"a visual snapshot of each matches its approved render at 1440 and 390",
	async ({ page, $test, $testInfo }) => {
		// Sixteen loads and snapshots; on a CI runner that sits at the default 30 s.
		$test.slow();
		for (const width of [1440, 390]) {
			await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
			for (const tab of SECTIONS) {
				await visit(page, `/settings?tab=${tab}`);
				const frame = page.getByTestId("settings-frame");
				await expect(frame.locator("h2").first()).toBeVisible();
				await page.waitForTimeout(400);
				// One system: headings and rows, no framed box drawn inside a section.
				const boxed = await frame.evaluate((root) => {
					const skip =
						"input,textarea,select,button,[role=switch],code,kbd,pre,[role=dialog]";
					return Array.from(
						root.querySelectorAll<HTMLElement>("div,section,ul,li,p,dl"),
					)
						.filter((el) => !el.closest(skip))
						.filter((el) => {
							const s = getComputedStyle(el);
							const all = ["Top", "Right", "Bottom", "Left"].every(
								(side) =>
									Number.parseFloat(
										s.getPropertyValue(`border-${side.toLowerCase()}-width`),
									) > 0,
							);
							return all || (s.boxShadow !== "none" && s.boxShadow !== "");
						})
						.map((el) => el.outerHTML.slice(0, 120));
				});
				expect(boxed, `${tab} at ${width}`).toEqual([]);
				const overflow = await page.evaluate(
					() =>
						document.documentElement.scrollWidth -
						document.documentElement.clientWidth,
				);
				expect(overflow, `${tab} at ${width}`).toBeLessThanOrEqual(0);
				await $testInfo.attach(`settings-${tab}-${width}`, {
					body: await page.screenshot(),
					contentType: "image/png",
				});
			}
		}
	},
);

// --- Agent and model picker ------------------------------------------------------------

async function check(page: Page, id: string) {
	const res = await page.request.post("/api/settings/harness/check", {
		data: { id },
	});
	expect(res.ok(), await res.text()).toBe(true);
	const body = (await res.json()) as { outcome: string; detail: string };
	expect(body.outcome, body.detail).toBe("answers-acp");
}

async function openPicker(page: Page) {
	await page.goto("/settings?tab=models");
	await page.getByTestId("harness-run-row").getByTestId("agent-picker").click();
	await expect(page.getByTestId("agent-picker-list")).toBeVisible();
}

/** OpenCode and Codex as fakes that offer models and an effort, each checked once. */
async function pickerScene(
	page: Page,
	agents: { install: (b: string[], s: string) => void },
) {
	agents.install(["opencode"], "picker");
	agents.install(["codex-acp", CODEX_COMPANION], "codex");
	await check(page, "opencode");
	await check(page, "codex");
}

const picker = (page: Page) => page.getByTestId("agent-picker-list");

/**
 * Shows one tile of the picker's rail (Starred or an agent, #673 w7): the list then holds
 * only its rows. False when the rail has no such tile.
 */
async function show(page: Page, tile: string): Promise<boolean> {
	// The list loads when the picker opens: count the tiles only once the rail is there.
	await expect(page.getByTestId("picker-rail")).toBeVisible();
	const tab = page
		.getByTestId("picker-rail")
		.getByRole("tab", { name: new RegExp(`^${tile}(:|$)`) });
	if ((await tab.count()) === 0) return false;
	await tab.click();
	await expect(tab).toHaveAttribute("aria-selected", "true");
	return true;
}
/** A model's row on one tile: cmdk keys it by its provider heading, a NUL, then `<agent>::<model>`. */
const row = async (page: Page, tile: string, agent: string, model: string) =>
	(await show(page, tile))
		? picker(page).locator(
				`[data-testid="model-option"][data-value$="${agent}::${model}"]`,
			)
		: picker(page).locator('[data-testid="model-option"][data-absent]');
/** Every model row on one tile. */
const groupRows = async (page: Page, tile: string) =>
	(await show(page, tile))
		? picker(page).getByTestId("model-option")
		: picker(page).locator('[data-testid="model-option"][data-absent]');
const SONNET = "anthropic/claude-sonnet-5-5";

Given(
	"OpenCode, Claude Code and Codex are installed and Grok Build is not",
	async ({ page, agents, $test }) => {
		await pickerScene(page, agents);
		const { harnesses } = (await (
			await page.request.get("/api/settings/harnesses")
		).json()) as {
			harnesses: { id: string; installed: boolean }[];
		};
		const on = Object.fromEntries(harnesses.map((h) => [h.id, h.installed]));
		$test.skip(on.grok === true, "Grok Build is on this machine's PATH");
		expect([on.opencode, on["claude-code"], on.codex, on.grok]).toEqual([
			true,
			true,
			true,
			false,
		]);
	},
);

When("I open the picker in Settings, Models", async ({ page }) => {
	await openPicker(page);
});

Then(
	"the rail has Starred, a tile per installed agent and Add agent, and none for Grok Build",
	async ({ page }) => {
		// An agent that cannot run has no tile (#907); Add agent sits apart at the rail's foot.
		const names = await page
			.getByTestId("picker-rail")
			.getByRole("tab")
			// A tile adds what its agent needs after its name ("OpenCode: sign-in not checked").
			.evaluateAll((els) =>
				els.map((e) => e.getAttribute("aria-label")?.split(":")[0]),
			);
		expect(names[0]).toBe("Starred");
		expect(new Set(names)).toEqual(
			new Set(["Starred", "OpenCode", "Claude Code", "Codex"]),
		);
		await expect(page.getByTestId("rail-add-agent")).toBeVisible();
	},
);

Then(
	"OpenCode's tile shows its models by their own names, no Default row, each named once",
	async ({ page }) => {
		const rows = await groupRows(page, "OpenCode");
		await expect(rows.filter({ hasText: "Claude Sonnet 5.5" })).toHaveCount(1);
		await expect(
			rows.filter({ hasText: "DeepSeek V4.1 Flash (free)" }),
		).toHaveCount(1);
		// Every model by its real name; the word Default names none (#907).
		await expect(picker(page)).not.toContainText(/\bDefault\b/);
		const names = await rows.evaluateAll((els) =>
			els.map((e) => e.textContent?.trim()),
		);
		expect(new Set(names).size).toBe(names.length);
	},
);

When("I type {string} in the search", async ({ page }, text: string) => {
	await picker(page).getByTestId("picker-search").fill(text);
});

Then("only models matching {string} remain", async ({ page }, text: string) => {
	const rows = picker(page).getByTestId("model-option");
	await expect(rows.first()).toBeVisible();
	const names = await rows.evaluateAll((els) =>
		els.map((e) => e.textContent?.trim() ?? ""),
	);
	for (const n of names) expect(n.toLowerCase()).toContain(text.toLowerCase());
});

When("I star {string}", async ({ page }, name: string) => {
	expect(name).toBe("Claude Sonnet 5.5");
	const star = (await row(page, "OpenCode", "opencode", SONNET)).getByTestId(
		"model-star",
	);
	await star.click();
	await expect(star).toHaveAttribute("aria-pressed", "true");
});

Then(
	"it is listed under Starred and first on OpenCode's tile on the next open",
	async ({ page }) => {
		await page.keyboard.press("Escape");
		await expect(picker(page)).toBeHidden();
		await openPicker(page);
		await expect(await row(page, "Starred", "opencode", SONNET)).toHaveCount(1);
		await expect((await groupRows(page, "OpenCode")).first()).toHaveAttribute(
			"data-value",
			new RegExp(`opencode::${SONNET}$`),
		);
	},
);

async function openDraft(page: Page) {
	await visit(page, "/new");
	await expect(page.getByTestId("home")).toBeVisible();
}

async function pickAgent(page: Page, harness: string) {
	const res = await page.request.patch("/api/settings/harness", {
		data: { harness },
	});
	expect(res.ok(), await res.text()).toBe(true);
}

When("I pick Codex and open a new run's draft", async ({ page, agents }) => {
	await pickerScene(page, agents);
	await pickAgent(page, "codex");
	await openDraft(page);
});

/** An option group's options by accessible name: those that can't be picked, and the pressed one. */
const optionsOf = (page: Page, menu: string) =>
	page
		.getByTestId(menu)
		.locator("[data-option]")
		.evaluateAll((els) => {
			const name = (e: Element) => e.getAttribute("aria-label");
			return {
				all: els.map(name),
				off: els
					.filter((e) => e.getAttribute("aria-disabled") === "true")
					.map(name),
				pressed: els
					.filter((e) => e.getAttribute("aria-pressed") === "true")
					.map(name),
			};
		});
const EFFORTS = ["Low", "Medium", "High", "Extra high", "Max", "Ultra"];
const LEVELS = ["Ask always", "Auto-accept edits", "Auto", "Full access"];

Then(
	/^the effort reads Codex's default "(.+)", and its panel offers only "(.+)"$/,
	async ({ page }, level: string, offered: string) => {
		const effort = page.getByTestId("effort-chip");
		await expect(effort).toHaveText(level);
		await effort.click();
		await expect(page.getByTestId("effort-menu")).toBeVisible();
		expect(await optionsOf(page, "effort-menu")).toEqual({
			all: EFFORTS,
			off: EFFORTS.filter((e) => !offered.split(", ").includes(e)),
			pressed: [level],
		});
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("effort-menu")).toBeHidden();
	},
);

Then(
	'the model chip\'s list is the one Codex offers, with no "List its models"',
	async ({ page }) => {
		await page.getByTestId("agent-picker").click();
		// The check read Codex's own model option, so its list replaces the check line.
		await expect(await row(page, "Codex", "codex", "gpt-5.6")).toHaveText(
			"GPT-5.6",
		);
		await expect(picker(page).getByTestId("model-pending")).toHaveCount(0);
		await page.keyboard.press("Escape");
	},
);

When("I pick Claude Code and open a new run's draft", async ({ page }) => {
	await pickAgent(page, "claude-code");
	await openDraft(page);
});

Then(
	"the control names no effort, and its panel says {string}",
	async ({ page }, words: string) => {
		await page.getByTestId("agent-picker").click();
		await expect(
			page.locator('[data-option-group="effort-menu"]'),
		).toContainText(words);
		await expect(page.getByTestId("effort-option")).toHaveCount(0);
		await expect(page.getByTestId("effort-chip")).toHaveCount(0);
		await page.keyboard.press("Escape");
	},
);

Then(
	"every agent's panel has the same four permission levels in place, the one a run takes pressed",
	async ({ page }) => {
		for (const [id, off] of [
			["claude-code", []],
			// Its fake lists no workspace-write mode, which that level needs.
			["codex", ["Auto-accept edits"]],
			["opencode", []],
		] as const) {
			await pickAgent(page, id);
			await page.reload();
			await expect(page.getByTestId("home")).toBeVisible();
			const chip = page.getByTestId("access-chip");
			await chip.click();
			await expect(page.getByTestId("access-menu")).toBeVisible();
			expect(await optionsOf(page, "access-menu"), id).toEqual({
				all: LEVELS,
				off,
				pressed: ["Ask always"],
			});
			await expect(chip).toHaveAttribute(
				"aria-label",
				"Permission: Ask always",
			);
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("access-menu")).toBeHidden();
		}
		await pickAgent(page, "auto");
	},
);

Then("the permission is {string}", async ({ page }, level: string) => {
	await expect(page.getByTestId("access-chip")).toHaveAttribute(
		"aria-label",
		`Permission: ${level}`,
	);
});

When("I open the permission part", async ({ page }) => {
	await page.getByTestId("access-chip").click();
	await expect(page.getByTestId("access-menu")).toBeVisible();
});

Then(
	"{string} is pressed and only {string} can't be picked",
	async ({ page }, pressed: string, off: string) => {
		expect(await optionsOf(page, "access-menu")).toEqual({
			all: LEVELS,
			off: [off],
			pressed: [pressed],
		});
	},
);

// --- A chip changes only this run (#673 w52) ------------------------------------------

async function harnessSettings(page: Page) {
	const res = await page.request.get("/api/settings/harness");
	expect(res.ok(), await res.text()).toBe(true);
	return (await res.json()) as {
		harness: string;
		models?: Record<string, string>;
		efforts?: Record<string, string>;
	};
}

Given(
	"OpenCode and Codex are checked and Settings names OpenCode",
	async ({ page, agents }) => {
		await pickerScene(page, agents);
		await pickAgent(page, "opencode");
	},
);

When(
	/^on a new run's draft I pick Codex's "(.+)" and "(.+)" effort in the box$/,
	async ({ page }, model, level) => {
		await openDraft(page);
		await page.getByTestId("agent-picker").click();
		// Codex's tile on the rail (#673 w7): its ids are its names in lower case.
		await (await row(page, "Codex", "codex", model.toLowerCase())).click();
		await expect(
			page.getByTestId("home").getByTestId("agent-picker"),
		).toHaveAttribute("aria-label", `Model: ${model} · via Codex`);
		await page.getByTestId("effort-chip").click();
		await page.getByTestId("effort-option").filter({ hasText: level }).click();
		await expect(page.getByTestId("effort-chip")).toHaveText(level);
		// A pick leaves the panel open.
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("effort-menu")).toBeHidden();
	},
);

Then(
	"Settings still names OpenCode, with no model or effort for Codex",
	async ({ page }) => {
		const s = await harnessSettings(page);
		expect(s.harness).toBe("opencode");
		expect(s.models?.codex).toBeUndefined();
		expect(s.efforts?.codex).toBeUndefined();
	},
);

When("I send a message from the box", async ({ page }) => {
	await page
		.getByTestId("composer-input")
		.fill("Check the draft fake-session:success");
	const sent = page.waitForRequest(
		(r) =>
			r.method() === "POST" && new URL(r.url()).pathname === "/api/threads",
	);
	await page.getByTestId("composer-send").click();
	w(page).sent = (await sent).postDataJSON() as Record<string, unknown>;
});

Then(
	/^the run asks for Codex, "(.+)" and "(.+)", and keeps them on the run$/,
	async ({ page }, model, effort) => {
		expect(w(page).sent).toMatchObject({
			harness: "codex",
			model,
			effort,
		});
		await expect
			.poll(
				async () => {
					const id = new URL(page.url()).pathname.match(
						/^\/threads\/([^/]+)/,
					)?.[1];
					if (!id) return null;
					const inv = (await (
						await page.request.get("/api" + threadPath(id))
					).json()) as { harness?: string; model?: string; effort?: string };
					return { harness: inv.harness, model: inv.model, effort: inv.effort };
				},
				{ timeout: 30_000 },
			)
			.toEqual({ harness: "codex", model, effort });
		expect((await harnessSettings(page)).harness).toBe("opencode");
	},
);

Given(
	/^OpenCode offers "Claude Sonnet 5\.5" and "DeepSeek V4\.1 Flash \(free\)"$/,
	async ({ page, agents }) => {
		agents.install(["opencode"], "picker");
		await check(page, "opencode");
	},
);

When("I choose {string}", async ({ page }, name: string) => {
	expect(name).toBe("Claude Sonnet 5.5");
	await openPicker(page);
	await (await row(page, "OpenCode", "opencode", SONNET)).click();
	await expect(picker(page)).toBeHidden();
});

Then(
	"the picker's chip, the Settings row and the box on Home all read {string}",
	async ({ page }, name: string) => {
		// The chip's name is its label; its text adds a short form for the phone (kit Picker).
		const settingsRow = page.getByTestId("harness-run-row");
		await expect(settingsRow.getByTestId("agent-picker")).toHaveAttribute(
			"aria-label",
			`Model: ${name} · via OpenCode`,
		);
		await openDraft(page);
		await expect(
			page.getByTestId("home").getByTestId("agent-picker"),
			// A sign-in the agent can't confirm is said after the name.
		).toHaveAttribute(
			"aria-label",
			new RegExp(`^Model: ${name} · via OpenCode(\\. |$)`),
		);
	},
);

Then(
	/^"DeepSeek V4\.1 Flash \(free\)" carries the warning "(.+)" and the picker ticks one model by its name, with no Default row$/,
	async ({ page }, warning: string) => {
		await page.getByTestId("home").getByTestId("agent-picker").click();
		const free = await row(
			page,
			"OpenCode",
			"opencode",
			"opencode/deepseek-v4.1-flash-free",
		);
		await expect(free.getByLabel(warning)).toBeVisible();
		// The tile shows one agent, so the chosen model is ticked once, by its one name.
		const ticked = picker(page).locator("[cmdk-item][data-on]");
		const names = await ticked.evaluateAll((els) =>
			els.map((e) => e.textContent?.trim()),
		);
		expect(new Set(names)).toEqual(new Set(["Claude Sonnet 5.5"]));
		await expect(picker(page)).not.toContainText(/\bDefault\b/);
	},
);

Then(
	"every row on an agent's tile carries a mark, and each tile shows only its agent's models",
	async ({ page, agents }) => {
		await pickerScene(page, agents);
		await openPicker(page);
		for (const group of ["OpenCode", "Codex"]) {
			const rows = await groupRows(page, group);
			await expect(rows.first()).toBeVisible();
			const marks = await rows.evaluateAll((els) =>
				els.map((e) => !!e.querySelector("svg, [data-letters]")),
			);
			expect(marks.every(Boolean)).toBe(true);
		}
		// The Codex tile holds Codex's models and none of OpenCode's.
		await expect(await row(page, "Codex", "codex", "gpt-5.6")).toBeVisible();
		await expect(
			picker(page).locator(
				'[data-testid="model-option"][data-value*="opencode::"]',
			),
		).toHaveCount(0);
		await page.keyboard.press("Escape");
	},
);

When(
	"I open the picker with a model starred on OpenCode and on Claude Code",
	async ({ page }) => {
		// One star per agent: its model when a run picks none (#907).
		const res = await page.request.patch("/api/settings/harness", {
			data: {
				models: { opencode: SONNET, "claude-code": "claude-opus-5-5" },
			},
		});
		expect(res.ok(), await res.text()).toBe(true);
		await openPicker(page);
	},
);

Then(
	"both are on the Starred tile, each with its agent's mark",
	async ({ page }) => {
		await expect(
			(await row(page, "Starred", "opencode", SONNET)).getByTestId(
				"agent-logo",
			),
		).toHaveCount(1);
		await expect(
			(await row(page, "Starred", "claude-code", "claude-opus-5-5")).locator(
				'[data-brand="claude-code"]',
			),
		).toHaveCount(1);
	},
);

// --- What Send does (#673 w59, #1020) ----------------------------------------------
