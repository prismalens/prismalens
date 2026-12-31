// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings/agents

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { textFaults } from "./text-faults";

type HarnessFixture = {
	id: string;
	label: string;
	binary: string;
	installed: boolean;
	install: string;
	defaultModel: string | null;
	tested: { version: string; date: string } | null;
	modelVia: "config" | "env" | "unsupported" | "acp";
	loginHint: string;
	localDefault?: {
		permission: {
			level: string | null;
			file: string;
			value: string;
			reason?: string;
		} | null;
	} | null;
	checked?: {
		at: string;
		outcome: string;
		detail: string;
		servedModel: string | null;
		effort: unknown;
		modes?: { id: string; name: string }[] | null;
		efforts?: unknown;
		images: boolean;
		sandbox?: unknown;
	} | null;
	models: {
		source: "harness" | "catalogue";
		asOf: string;
		entries: {
			id: string;
			name: string;
			status: string | null;
			description?: string;
		}[];
	};
	envVars?: { name: string; state: "unset" | "set" | "env"; inEnv?: boolean }[];
};

const NO_MODELS: HarnessFixture["models"] = {
	source: "catalogue",
	asOf: "2026-09-23T00:00:00Z",
	entries: [],
};

const CLAUDE_INSTALLED: HarnessFixture = {
	id: "claude-code",
	label: "Claude Code",
	binary: "claude-agent-acp",
	installed: true,
	install:
		"npm i -g @agentclientprotocol/claude-agent-acp  (set ANTHROPIC_API_KEY)",
	defaultModel: null,
	tested: null,
	modelVia: "env",
	loginHint: "`claude /login`, or `ANTHROPIC_API_KEY` in env",
	models: NO_MODELS,
};

// These are the models the fixture agent reports for this login.
const OPENCODE_MODELS: HarnessFixture["models"] = {
	source: "harness",
	asOf: "2026-09-23T00:00:00Z",
	entries: [
		{
			id: "vendor/fixture-current",
			name: "Fixture Current",
			status: "current",
		},
		{ id: "vendor/fixture-old", name: "Fixture Old", status: "legacy" },
	],
};

const OPENCODE_INSTALLED: HarnessFixture = {
	id: "opencode",
	label: "OpenCode",
	binary: "opencode",
	installed: true,
	install:
		"curl -fsSL https://opencode.ai/install | bash  (or: npm i -g opencode-ai)",
	defaultModel: null,
	tested: { version: "1.18.30", date: "2026-09-20" },
	modelVia: "config",
	loginHint: "`opencode auth login`, or a provider key in env",
	models: OPENCODE_MODELS,
};

const CODEX_INSTALLED: HarnessFixture = {
	id: "codex",
	label: "Codex",
	binary: "codex-acp",
	installed: true,
	install: "npm i -g @agentclientprotocol/codex-acp  (set OPENAI_API_KEY)",
	defaultModel: null,
	tested: null,
	modelVia: "unsupported",
	loginHint: "`codex login`, or `OPENAI_API_KEY` in env",
	models: NO_MODELS,
};

const GROK_MISSING: HarnessFixture = {
	id: "grok",
	label: "Grok Build",
	binary: "grok",
	installed: false,
	install: "npm i -g @xai-official/grok (or the installer at x.ai/cli)",
	defaultModel: null,
	tested: null,
	modelVia: "acp",
	loginHint: "`grok login`, or `XAI_API_KEY` in env",
	models: NO_MODELS,
};

/** A machine with opencode (CI-tested, on PATH), claude-code and codex (both
 * installed, untested), and Grok Build missing. */
const RUNNABLE: HarnessFixture[] = [
	OPENCODE_INSTALLED,
	CLAUDE_INSTALLED,
	CODEX_INSTALLED,
	GROK_MISSING,
];

/** The falsifier machine: no harness binary anywhere. */
const NOTHING: HarnessFixture[] = [
	{ ...OPENCODE_INSTALLED, installed: false },
	{ ...CLAUDE_INSTALLED, installed: false },
	GROK_MISSING,
];

const NO_HARNESS_REASON =
	"No coding agent on this machine. Install one: " +
	NOTHING.map((row) => row.label + ": " + row.install).join("; ") +
	".";

const isHarnessesUrl = (url: URL) => url.pathname === "/api/settings/harnesses";

async function serveHarnesses(
	page: Page,
	harnesses: HarnessFixture[],
	selection: {
		runnable: boolean;
		harness: string | null;
		pinned: boolean;
		pinnedBy?: "env" | "settings" | null;
		blockedReason: string | null;
	},
	instances: object[] = [],
): Promise<void> {
	await page.route(isHarnessesUrl, async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({
				harnesses: withRunnable(harnesses),
				selection,
				instances,
			}),
		});
	});
}

/** The #907 fields a fixture leaves out: it can run when installed and its last check, if any, answered. */
function withRunnable(harnesses: HarnessFixture[]) {
	return harnesses.map((h) => ({
		runnable:
			h.installed && (!h.checked || h.checked.outcome === "answers-acp"),
		cliBinary: h.binary,
		configDir: null,
		providerKeys: [],
		envVars: [],
		...h,
	}));
}

async function failHarnesses(page: Page): Promise<void> {
	await page.route(isHarnessesUrl, async (route) => {
		await route.fulfill({
			status: 500,
			contentType: "application/json",
			body: JSON.stringify({
				code: "INTERNAL_SERVER_ERROR",
				message: "harness status unavailable",
				status: 500,
			}),
		});
	});
}

const isHarnessSettingsUrl = (url: URL) =>
	url.pathname === "/api/settings/harness";

type SettingsFixture = {
	harness: string;
	models?: Record<string, string | null>;
	efforts?: Record<string, string | null>;
	accessLevels?: Record<string, string | null>;
	favourites?: { harness: string; model: string }[];
	hiddenModels?: Record<string, string[] | null>;
	modelOrder?: Record<string, string[] | null>;
	envNames?: Record<string, string[]>;
};

/** The persisted harness choice `GET /settings/harness` answers with. */
async function serveHarnessSettings(
	page: Page,
	settings: SettingsFixture,
	patches: Record<string, unknown>[] = [],
): Promise<void> {
	let current = { ...settings };
	await page.route(isHarnessSettingsUrl, async (route) => {
		if (route.request().method() === "PATCH") {
			const { env, ...body } = (route.request().postDataJSON() || {}) as Record<
				string,
				unknown
			>;
			patches.push(env ? { ...body, env } : body);
			// The server keeps values and answers names only (#907).
			const names = { ...current.envNames };
			for (const [id, rows] of Object.entries(
				(env ?? {}) as Record<string, Record<string, string | null>>,
			))
				names[id] = Object.entries(rows)
					.filter(([, v]) => v !== null)
					.map(([n]) => n);
			current = {
				...current,
				...body,
				envNames: names,
				hiddenModels: {
					...current.hiddenModels,
					...(body.hiddenModels as Record<string, string[] | null> | undefined),
				},
				modelOrder: {
					...current.modelOrder,
					...(body.modelOrder as Record<string, string[] | null> | undefined),
				},
				models: {
					...current.models,
					...(body.models as Record<string, string | null> | undefined),
				},
				efforts: {
					...current.efforts,
					...(body.efforts as Record<string, string | null> | undefined),
				},
				accessLevels: {
					...current.accessLevels,
					...(body.accessLevels as Record<string, string | null> | undefined),
				},
			} as typeof current;
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify(current),
			});
			return;
		}
		if (route.request().method() === "GET") {
			await route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify(current),
			});
			return;
		}
		await route.fallback();
	});
}

/** Settings, Agents: the agents on this machine, each row opening its own page (#1101 cat 18). */
async function openHarnessSettings(
	page: Page,
	settings: SettingsFixture = {
		harness: "auto",
	},
): Promise<void> {
	await serveHarnessSettings(page, settings);
	await page.goto("/settings?tab=agent");
	await expect(page.getByTestId("settings-title")).toHaveText("Agents", {
		timeout: 15_000,
	});
}

/** Settings, Models: New thread's agent and model chip, the old card's picker (#1101 cat 18). */
async function openModels(page: Page): Promise<void> {
	await page.goto("/settings?tab=models");
	await expect(page.getByTestId("models-settings")).toBeVisible({
		timeout: 15_000,
	});
}

/** Settings, Permissions: each agent's default level (#1101 cat 18). */
async function openPermissions(page: Page): Promise<void> {
	await page.goto("/settings?tab=permissions");
	await expect(page.getByTestId("permissions-settings")).toBeVisible({
		timeout: 15_000,
	});
}

const card = (page: Page) => page.getByTestId("harness-settings");
const chip = (page: Page) =>
	page.getByTestId("harness-run-row").getByTestId("agent-picker");
const list = (page: Page) => page.getByTestId("agent-picker-list");
/**
 * Shows one tile of the picker's rail (Starred or an agent, #673 w7): the list then holds
 * only its rows. False when the rail has no such tile.
 */
async function show(page: Page, tile: string): Promise<boolean> {
	// The list loads when the picker opens: count the tiles only once the rail is there.
	await expect(page.getByTestId("picker-rail")).toBeVisible();
	const tab = page
		.getByTestId("picker-rail")
		.getByRole("tab", { name: tile, exact: true });
	if ((await tab.count()) === 0) return false;
	await tab.click();
	await expect(tab).toHaveAttribute("aria-selected", "true");
	return true;
}
/** A model's row on one tile: its value is its provider heading, then `<agent>::<model>`. */
const option = async (
	page: Page,
	tile: string,
	agent: string,
	model: string,
) =>
	(await show(page, tile))
		? list(page).locator(
				`[data-testid="model-option"][data-value$="${agent}::${model}"]`,
			)
		: list(page).locator('[data-testid="model-option"][data-absent]');
const groupRows = async (page: Page, tile: string) =>
	(await show(page, tile))
		? list(page).getByTestId("model-option")
		: list(page).locator('[data-testid="model-option"][data-absent]');
/** The agent a chip is on, by its mark: OpenCode's logo, a letter tile for the rest. */
const mark = (page: Page, selector: string) =>
	chip(page).locator(`[data-fact="agent"]${selector}`);

test.describe("Settings, Agents, Models and Permissions (#501/#609, #1101 cat 18)", () => {
	test("only runnable agents are listed; one warning when none can run (#907)", async ({
		page,
	}) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
		await openHarnessSettings(page);

		const registry = page.getByTestId("harness-registry");
		for (const h of [OPENCODE_INSTALLED, CLAUDE_INSTALLED, CODEX_INSTALLED]) {
			const row = registry.getByTestId(`harness-row-${h.id}`);
			await expect(row).toContainText(h.label);
			await expect(row.getByTestId(`harness-open-${h.id}`)).toHaveAttribute(
				"href",
				`/settings?tab=agent&agent=${h.id}`,
			);
		}
		await expect(registry.getByTestId("harness-row-grok")).toHaveCount(0);
		await expect(registry.getByText("not installed")).toHaveCount(0);
		await expect(page.getByTestId("harness-add-agent").first()).toBeVisible();
		await expect(page.getByTestId("harness-none-available")).toHaveCount(0);

		await page.unroute(isHarnessesUrl);
		await serveHarnesses(page, NOTHING, {
			runnable: false,
			harness: null,
			pinned: false,
			pinnedBy: null,
			blockedReason: NO_HARNESS_REASON,
		});
		await page.reload();
		await expect(page.getByTestId("harness-none-available")).toHaveText(
			"No agent can run. Add one to start threads.",
		);
		await expect(registry.locator('[data-testid^="harness-row-"]')).toHaveCount(
			0,
		);
	});

	test("no Default row: the agent's own default shows as the model it runs (#902 f10, #907)", async ({
		page,
	}) => {
		const claude: HarnessFixture = {
			...CLAUDE_INSTALLED,
			modelVia: "acp",
			models: {
				source: "harness",
				asOf: "2026-10-23T00:00:00Z",
				entries: [
					{
						id: "default",
						name: "Default (recommended)",
						status: null,
						description: "Fixture Opus",
					},
					{ id: "fixture-sonnet", name: "Fixture Sonnet", status: null },
					{ id: "fixture-opus", name: "Fixture Opus", status: null },
				],
			},
			checked: {
				at: "2026-10-23T00:00:00Z",
				outcome: "answers-acp",
				detail: "answers ACP",
				servedModel: "default",
				effort: null,
				images: false,
			},
		};
		await serveHarnesses(page, [claude], {
			runnable: true,
			harness: "claude-code",
			pinned: true,
			pinnedBy: "settings",
			blockedReason: null,
		});
		const patches: Record<string, unknown>[] = [];
		await serveHarnessSettings(
			page,
			{ harness: "claude-code", models: { "claude-code": "default" } },
			patches,
		);
		await openModels(page);
		// The chip names the model the agent's default entry runs, never "Default".
		await expect(chip(page)).toHaveAttribute(
			"aria-label",
			"Model: Fixture Opus · via Claude Code",
		);
		await chip(page).click();
		await expect(list(page)).not.toContainText("Default");
		await expect(await groupRows(page, "Claude Code")).toHaveCount(2);
		await expect(
			await option(page, "Claude Code", "claude-code", "fixture-opus"),
		).toHaveAttribute("data-on", "true");
		// The star is the agent's model in Settings: one per agent.
		await (await option(page, "Claude Code", "claude-code", "fixture-sonnet"))
			.getByTestId("model-star")
			.click();
		await expect
			.poll(() => patches.at(-1))
			.toEqual({ models: { "claude-code": "fixture-sonnet" } });
	});

	test("hide, star and reorder a model from the agent page", async ({
		page,
	}) => {
		await serveHarnesses(
			page,
			[{ ...OPENCODE_INSTALLED, modelVia: "acp" }, CLAUDE_INSTALLED],
			{
				runnable: true,
				harness: "opencode",
				pinned: false,
				pinnedBy: null,
				blockedReason: null,
			},
		);
		const patches: Record<string, unknown>[] = [];
		await serveHarnessSettings(page, { harness: "opencode" }, patches);
		await page.goto("/settings?tab=agent&agent=opencode");
		await expect(page.getByTestId("agent-detail-title")).toHaveText("OpenCode");
		const models = page.getByTestId("agent-models");
		await expect(page.getByTestId("agent-models-count")).toHaveText(
			"2 of 2 shown",
		);

		await models.getByLabel("Show Fixture Old in the picker").click();
		await expect
			.poll(() => patches.at(-1))
			.toEqual({
				hiddenModels: { opencode: ["vendor/fixture-old"] },
			});
		await models.getByLabel("Star Fixture Old").click();
		await expect
			.poll(() => patches.at(-1))
			.toEqual({ models: { opencode: "vendor/fixture-old" } });
		await expect(models).toContainText(
			"A run with no model picked uses the starred one, Fixture Old.",
		);
		await expect(models).not.toContainText("Default");
		await models.getByLabel("Move Fixture Old up").click();
		await expect
			.poll(() => patches.at(-1))
			.toEqual({
				modelOrder: {
					opencode: ["vendor/fixture-old", "vendor/fixture-current"],
				},
			});
		await expect(models.getByLabel("Move Fixture Old up")).toBeDisabled();

		// Hidden, the starred model still lists, first: a run with none picked uses it.
		await page.getByTestId("agent-detail-back").click();
		await expect(page.getByTestId("settings-title")).toHaveText("Agents");
		await openModels(page);
		await chip(page).click();
		await expect(await groupRows(page, "OpenCode")).toHaveCount(2);
		await expect((await groupRows(page, "OpenCode")).first()).toHaveText(
			"Fixture Old",
		);
		await expect(
			await option(page, "Starred", "opencode", "vendor/fixture-old"),
		).toHaveCount(1);
		// Unstarred, the hidden model leaves the picker.
		await (await option(page, "OpenCode", "opencode", "vendor/fixture-old"))
			.getByLabel("Unstar Fixture Old")
			.click();
		await expect(await groupRows(page, "OpenCode")).toHaveCount(1);
		await expect(await groupRows(page, "OpenCode")).toHaveText(
			"Fixture Current",
		);
		await expect(await groupRows(page, "Starred")).toHaveCount(0);
	});

	test("binary path refusal shows under the field", async ({ page }) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
		await serveHarnessSettings(page, { harness: "opencode" });
		await page.route(isHarnessSettingsUrl, async (route) => {
			if (route.request().method() !== "PATCH") return route.fallback();
			await route.fulfill({
				status: 400,
				contentType: "application/json",
				body: JSON.stringify({
					defined: false,
					code: "BAD_REQUEST",
					status: 400,
					message: "No program at /nope/opencode.",
				}),
			});
		});
		await page.goto("/settings?tab=agent&agent=opencode");
		const input = page.getByTestId("runtime-binary-input");
		await input.fill("/nope/opencode");
		await input.press("Enter");
		await expect(page.getByTestId("runtime-binary-error")).toHaveText(
			"No program at /nope/opencode.",
		);
	});

	for (const width of [390, 1280])
		test(`a refused path and a login its agent can't run each say why in full at ${width} px`, async ({
			page,
		}) => {
			const path =
				"/Users/morgan/Library/Application Support/version-manager/installs/opencode/1.18.5/bin/opencode";
			const why = `No program at ${path}.`;
			const old =
				"OpenCode 1.18.5 isolated instances need the tested 1.19 release.";
			const login = {
				id: "9f0c2f3e-6f0b-4c43-9a53-0d6f3a1c7b21",
				harness: "opencode",
				label: "Work",
				home: "/Users/morgan/.prismalens/agent-instances/9f0c2f3e/home",
				createdAt: "2026-12-01T00:00:00.000Z",
				envModel: null,
				localDefault: null,
				modelFacts: {},
				checked: null,
				signIn: null,
				signOut: null,
				endpoint: null,
				note: "Own saved logins. Your OpenCode config still applies, and these keys from your environment still reach it: GROQ_API_KEY.",
				versionRefusal: old,
				keychain: null,
			};
			await page.setViewportSize({ width, height: 900 });
			await serveHarnesses(
				page,
				[OPENCODE_INSTALLED],
				{
					runnable: true,
					harness: "opencode",
					pinned: false,
					pinnedBy: null,
					blockedReason: null,
				},
				[login],
			);
			await serveHarnessSettings(page, { harness: "opencode" });
			await page.route(isHarnessSettingsUrl, async (route) => {
				if (route.request().method() !== "PATCH") return route.fallback();
				await route.fulfill({
					status: 400,
					contentType: "application/json",
					body: JSON.stringify({
						defined: false,
						code: "BAD_REQUEST",
						status: 400,
						message: why,
					}),
				});
			});
			await page.goto("/settings?tab=agent&agent=opencode");
			const input = page.getByTestId("runtime-binary-input");
			await input.fill(path);
			await input.press("Enter");
			await expect(page.getByTestId("runtime-binary-error")).toHaveText(why);
			await expect(
				page.getByTestId(`agent-instance-version-${login.id}`),
			).toHaveText(old);
			const cut = (await page.evaluate(textFaults)).map((f) => f.text);
			expect(cut.filter((text) => text === why || text === old)).toEqual([]);
		});

	test("env variables read Not set, From environment or Key set; a value is never shown (#907)", async ({
		page,
	}) => {
		const opencode = (state: "unset" | "set"): HarnessFixture => ({
			...OPENCODE_INSTALLED,
			envVars: [
				{ name: "OPENAI_API_KEY", state: "env" },
				{ name: "OPENROUTER_API_KEY", state },
			],
		});
		const selection = {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		};
		await serveHarnesses(
			page,
			[opencode("unset"), CLAUDE_INSTALLED],
			selection,
		);
		const patches: Record<string, unknown>[] = [];
		await serveHarnessSettings(page, { harness: "opencode" }, patches);
		await page.goto("/settings?tab=agent&agent=opencode");
		await expect(page.getByTestId("env-state-OPENAI_API_KEY")).toHaveText(
			"From environment",
		);
		await expect(page.getByTestId("env-state-OPENROUTER_API_KEY")).toHaveText(
			"Not set",
		);
		await page
			.getByTestId("env-row-OPENROUTER_API_KEY")
			.getByTestId("env-set")
			.click();
		await expect(page.getByTestId("env-name")).toHaveValue(
			"OPENROUTER_API_KEY",
		);
		await expect(page.getByTestId("env-value")).toHaveAttribute(
			"type",
			"password",
		);
		// The server answers the new state, never the value.
		await serveHarnesses(page, [opencode("set"), CLAUDE_INSTALLED], selection);
		await page.getByTestId("env-value").fill("sk-or-secret");
		await page.getByTestId("env-add-button").click();
		await expect
			.poll(() => patches.at(-1))
			.toEqual({
				env: { opencode: { OPENROUTER_API_KEY: "sk-or-secret" } },
			});
		await expect(page.getByTestId("env-state-OPENROUTER_API_KEY")).toHaveText(
			"Key set",
		);
		await expect(page.getByTestId("agent-environment")).not.toContainText(
			"sk-or-secret",
		);
	});

	test("shows the tested version and sign-in per row, and no model list for a harness that has not been checked (#634)", async ({
		page,
	}) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
		await openHarnessSettings(page);

		// A row carries one state word; the version and sign-in line are on the agent's page (#911).
		const registry = page.getByTestId("harness-registry");
		await expect(registry.getByTestId("harness-tested-opencode")).toHaveCount(
			0,
		);
		await expect(
			registry.getByTestId("harness-check-result-opencode"),
		).toBeVisible();
		await page.goto("/settings?tab=agent&agent=opencode");
		await expect(page.getByTestId("harness-tested-opencode")).toHaveText(
			"tested with 1.18.30",
		);
		// The hint renders its backticked spans as code, so match the text without them.
		await expect(
			page
				.getByTestId("agent-detail-capabilities")
				.locator("code", { hasText: "opencode auth login" }),
		).toBeVisible();
		await page.goto("/settings?tab=agent&agent=claude-code");
		await expect(page.getByTestId("agent-detail-title")).toHaveText(
			"Claude Code",
		);
		await expect(page.getByTestId("harness-tested-claude-code")).toHaveCount(0);

		// Without a star or a current model, the chip names the agent's first listed model.
		await openModels(page);
		await expect(chip(page)).toHaveAttribute(
			"aria-label",
			"Model: Fixture Current · via OpenCode",
		);
		await chip(page).click();
		await expect(list(page)).not.toContainText("Default");
		await expect(await groupRows(page, "OpenCode")).toHaveCount(2);

		// Codex takes its model by its own settings until a check says otherwise:
		// its tile holds a line asking for a check, no models.
		await expect(await groupRows(page, "Codex")).toHaveCount(0);
		await expect(list(page).getByTestId("model-pending")).toHaveText(
			"List its models",
		);
	});

	test("a model starred for a harness that cannot take one is listed under Starred, and unstarring clears it (#639, #907)", async ({
		page,
	}) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: false,
			harness: "codex",
			pinned: true,
			pinnedBy: "settings",
			blockedReason:
				"Codex picks its own model. Unstar vendor/stale in the picker above.",
		});
		const patches: Record<string, unknown>[] = [];
		await serveHarnessSettings(
			page,
			{ harness: "codex", models: { codex: "vendor/stale" } },
			patches,
		);
		await openModels(page);

		// A row's sentence is its label's hint (SettingRow); New thread's is the gate's reason.
		await expect(
			page.getByTestId("harness-run-row").getByTestId("setting-about"),
		).toHaveAttribute("aria-description", /^Codex picks its own model/);
		// Codex lists no models until a check, so its stored one shows under Starred alone,
		// starred; unstarring it clears it.
		await chip(page).click();
		await expect(await groupRows(page, "Codex")).toHaveCount(0);
		const stale = await option(page, "Starred", "codex", "vendor/stale");
		await expect(stale).toHaveText("vendor/stale");
		await expect(stale.getByTestId("model-star")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await stale.getByTestId("model-star").click();
		await expect
			.poll(() => patches.at(-1))
			.toEqual({ models: { codex: null } });
	});

	test("works from the keyboard: Enter on a star clears a blocking model, Enter picks the first row, and Enter stars a model (#781 review, #907)", async ({
		page,
	}) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: false,
			harness: "codex",
			pinned: true,
			pinnedBy: "settings",
			blockedReason:
				"Codex picks its own model. Unstar vendor/stale in the picker above.",
		});
		const patches: Record<string, unknown>[] = [];
		await serveHarnessSettings(
			page,
			{
				harness: "codex",
				// Grok Build is not installed; its star must not be pickable.
				models: {
					codex: "vendor/stale",
					grok: "vendor/ghost",
					opencode: "vendor/fixture-current",
				},
			},
			patches,
		);
		await openModels(page);

		// The blocking model's own row is starred; Enter on its star clears it.
		await chip(page).click();
		const stale = await option(page, "Starred", "codex", "vendor/stale");
		await stale.getByTestId("model-star").focus();
		await page.keyboard.press("Enter");
		await expect.poll(() => patches.length).toBe(1);
		expect(patches[0]).toEqual({ models: { codex: null } });
		await page.keyboard.press("Escape");
		await expect(list(page)).toHaveCount(0);

		// Starred lists installed agents only, first; Enter picks the row the list opens on.
		await chip(page).click();
		await expect(await groupRows(page, "Starred")).toHaveCount(1);
		await expect(
			await option(page, "Starred", "opencode", "vendor/fixture-current"),
		).toBeVisible();
		// From the shown tile, Right goes to the search, where Enter picks the first row.
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Enter");
		await expect.poll(() => patches.length).toBe(2);
		expect(patches[1]).toEqual({
			harness: "opencode",
			models: { opencode: "vendor/fixture-current" },
		});
		await expect(list(page)).toHaveCount(0);

		// A focused star toggles on Enter, and picks nothing.
		await chip(page).click();
		await (await option(page, "OpenCode", "opencode", "vendor/fixture-old"))
			.getByTestId("model-star")
			.focus();
		await page.keyboard.press("Enter");
		await expect.poll(() => patches.length).toBe(3);
		// One star per agent: starring another replaces it.
		expect(patches[2]).toEqual({ models: { opencode: "vendor/fixture-old" } });
		await expect(list(page)).toBeVisible();
	});

	test("reaches the rail's Add agent tile and the highlighted row's star toggle with arrows alone, since Tab leaves the picker", async ({
		page,
	}) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
		const patches: Record<string, unknown>[] = [];
		await serveHarnessSettings(
			page,
			{ harness: "opencode", models: { opencode: "vendor/fixture-current" } },
			patches,
		);
		await openModels(page);
		await chip(page).focus();
		await page.keyboard.press("Enter");
		const search = page.getByTestId("picker-search");
		await expect(search).toBeFocused();
		const rail = page.getByTestId("picker-rail");
		const shown = rail.locator('[role="tab"][aria-selected="true"]');
		const shownName = await shown.getAttribute("aria-label");

		// Left at the caret's start lands on the shown tile; Down walks every tile in order,
		// then the Add agent tile, then wraps to the first; Up wraps back to Add agent.
		await page.keyboard.press("ArrowLeft");
		await expect(shown).toBeFocused();
		const tiles = await rail.getByRole("tab").all();
		const labels = await rail
			.getByRole("tab")
			.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
		const from = labels.indexOf(shownName);
		const walked: { label: string | null; selected: string | null }[] = [];
		for (const t of tiles.slice(from + 1)) {
			await page.keyboard.press("ArrowDown");
			await t
				.locator(":scope:focus[aria-selected='true']")
				.waitFor({ timeout: 5_000 })
				.catch(() => undefined);
			walked.push(
				await page.evaluate(() => ({
					label: document.activeElement?.getAttribute("aria-label") ?? null,
					selected:
						document.activeElement?.getAttribute("aria-selected") ?? null,
				})),
			);
		}
		expect(walked).toEqual(
			labels.slice(from + 1).map((label) => ({ label, selected: "true" })),
		);
		const lastShown = await shown.getAttribute("aria-label");
		const addTile = page.getByTestId("rail-add-agent");
		await page.keyboard.press("ArrowDown");
		await expect(addTile).toBeFocused();
		// Onto an action tile: the shown rows stay and nothing runs.
		await expect(shown).toHaveAttribute("aria-label", lastShown ?? "");
		await expect(page.getByTestId("add-agent-dialog")).toHaveCount(0);
		await page.keyboard.press("ArrowDown");
		await expect(tiles[0]).toBeFocused();
		await page.keyboard.press("ArrowUp");
		await expect(addTile).toBeFocused();
		// Right from any tile returns to the search.
		await page.keyboard.press("ArrowRight");
		await expect(search).toBeFocused();

		// Show OpenCode's rows: Right from the empty search reaches the highlighted row's star.
		await page.keyboard.press("ArrowLeft");
		while (
			(await rail
				.getByRole("tab", { name: "OpenCode", exact: true })
				.getAttribute("aria-selected")) !== "true"
		)
			await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowRight");
		await expect(search).toBeFocused();
		const first = list(page).locator(
			'[data-testid="model-option"][data-active="true"]',
		);
		await expect(first).toHaveCount(1);
		// The one toggle outside the options is named for the highlighted row and follows its star.
		const toggle = page.getByTestId("picker-row-control");
		await page.keyboard.press("ArrowRight");
		await expect(toggle).toBeFocused();
		await expect(toggle).toHaveAccessibleName("Unstar Fixture Current");
		await expect(toggle).toHaveAttribute("aria-pressed", "true");
		// Down from the toggle returns to the search with the next row highlighted.
		const firstValue = await first.getAttribute("data-value");
		await page.keyboard.press("ArrowDown");
		await expect(search).toBeFocused();
		await expect(first).not.toHaveAttribute("data-value", firstValue ?? "");
		await page.keyboard.press("ArrowUp");
		await expect(first).toHaveAttribute("data-value", firstValue ?? "");
		await page.keyboard.press("ArrowRight");
		await expect(toggle).toBeFocused();
		await page.keyboard.press("ArrowLeft");
		await expect(search).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(first).toHaveAttribute(
			"data-value",
			/opencode::vendor\/fixture-old$/,
		);
		await page.keyboard.press("ArrowRight");
		await expect(toggle).toBeFocused();
		await expect(toggle).toHaveAccessibleName("Star Fixture Old");
		await expect(toggle).toHaveAttribute("aria-pressed", "false");
		// Enter on the toggle stars that model, picks nothing, and the list stays open.
		await page.keyboard.press("Enter");
		await expect
			.poll(() => patches)
			.toEqual([{ models: { opencode: "vendor/fixture-old" } }]);
		await expect(toggle).toHaveAccessibleName("Unstar Fixture Old");
		await expect(toggle).toHaveAttribute("aria-pressed", "true");
		await expect(list(page)).toBeVisible();

		// Shift+Tab from the toggle closes the picker onto the control before the chip,
		// picking nothing: Tab from there lands back on the chip.
		await page.keyboard.press("Shift+Tab");
		await expect(list(page)).toHaveCount(0);
		await expect(chip(page)).not.toBeFocused();
		await page.keyboard.press("Tab");
		await expect(chip(page)).toBeFocused();
		expect(patches).toHaveLength(1);

		// Enter on the Add agent tile, reached by arrows, runs it.
		await page.keyboard.press("Enter");
		await expect(search).toBeFocused();
		await page.keyboard.press("ArrowLeft");
		for (let i = 0; i < tiles.length + 1; i++) {
			if (await addTile.evaluate((e) => e === document.activeElement)) break;
			await page.keyboard.press("ArrowDown");
		}
		await expect(addTile).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page.getByTestId("add-agent-dialog")).toBeVisible();
	});

	test("shows the install hint for a harness that is not installed, under Add agent (#907)", async ({
		page,
	}) => {
		await serveHarnesses(page, NOTHING, {
			runnable: false,
			harness: null,
			pinned: false,
			pinnedBy: null,
			blockedReason: NO_HARNESS_REASON,
		});
		await openHarnessSettings(page);

		await page.getByTestId("harness-add-agent").first().click();
		await expect(page.getByTestId("add-agent-tile-grok-state")).toHaveText(
			"Not installed",
		);
		await page.getByTestId("add-agent-tile-grok").click();
		await page.getByTestId("add-agent-next").click();
		await expect(page.getByTestId("add-agent-copy")).toContainText(
			GROK_MISSING.install,
		);
	});

	test("names the agent the gate would start, auto-selected", async ({
		page,
	}) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
		await openHarnessSettings(page);

		await expect(page.getByTestId("harness-note-opencode")).toHaveText(
			"Used by the next run",
		);
		await expect(page.getByTestId("harness-note-codex")).toHaveCount(0);
		await expect(page.getByTestId("harness-pinned-notice")).toHaveCount(0);
		await openModels(page);
		await expect(mark(page, '[data-brand="opencode"]')).toHaveCount(1);
		await expect(chip(page)).toHaveAttribute(
			"aria-label",
			"Model: Fixture Current · via OpenCode",
		);
	});

	test("shows a notice that PRISMALENS_HARNESS overrides the picker when pinned", async ({
		page,
	}) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: true,
			harness: "claude-code",
			pinned: true,
			pinnedBy: "env",
			blockedReason: null,
		});
		await openHarnessSettings(page);

		await expect(page.getByTestId("harness-pinned-notice")).toContainText(
			"PRISMALENS_HARNESS",
		);
		await expect(page.getByTestId("harness-note-claude-code")).toHaveText(
			"Used by the next run",
		);
		await openModels(page);
		await expect(mark(page, '[data-brand="claude-code"]')).toHaveCount(1);
	});

	test("states plainly when no harness is available, with the server's reason", async ({
		page,
	}) => {
		await serveHarnesses(page, NOTHING, {
			runnable: false,
			harness: null,
			pinned: false,
			pinnedBy: null,
			blockedReason: NO_HARNESS_REASON,
		});
		await openHarnessSettings(page);

		await expect(page.getByTestId("harness-none-available")).toBeVisible();
		// The gate's reason, verbatim, under New thread's agent.
		await openModels(page);
		await expect(
			page.getByTestId("harness-run-row").getByTestId("setting-about"),
		).toHaveAttribute("aria-description", NO_HARNESS_REASON);
	});

	test("keeps the page usable when the status endpoint fails", async ({
		page,
	}) => {
		await failHarnesses(page);
		await openHarnessSettings(page);

		await expect(page.getByTestId("harness-status-error")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("harness-add-agent").first()).toBeVisible();
	});

	test("stops at a 429 instead of retrying it, and shows the error (#527)", async ({
		page,
	}) => {
		let calls = 0;
		await page.route(isHarnessesUrl, async (route) => {
			calls++;
			await route.fulfill({
				status: 429,
				contentType: "application/json",
				headers: { "retry-after": "60" },
				body: JSON.stringify({
					code: "TOO_MANY_REQUESTS",
					message: "ThrottlerException: Too Many Requests",
					status: 429,
				}),
			});
		});
		await openHarnessSettings(page);

		await expect(page.getByTestId("harness-status-error")).toBeVisible();
		// Every mount issues one request; none of them is a retry.
		await page.waitForTimeout(1_500);
		const mounted = calls;
		await page.waitForTimeout(2_000);
		expect(calls).toBe(mounted);
		expect(calls).toBeLessThanOrEqual(2);
	});

	test("saves the picked harness and model through PATCH /settings/harness", async ({
		page,
	}) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
		const patches: Record<string, unknown>[] = [];
		await serveHarnessSettings(page, { harness: "auto" }, patches);
		await openModels(page);

		// A model chosen under an agent saves both at once, by name.
		await expect(chip(page)).toHaveAttribute(
			"aria-label",
			"Model: Fixture Current · via OpenCode",
		);
		await chip(page).click();
		await (
			await option(page, "OpenCode", "opencode", "vendor/fixture-old")
		).click();
		await expect.poll(() => patches.length).toBe(1);
		expect(patches[0]).toEqual({
			harness: "opencode",
			models: { opencode: "vendor/fixture-old" },
		});
		await expect(chip(page)).toHaveAttribute(
			"aria-label",
			"Model: Fixture Old · via OpenCode",
		);
	});

	test("lists the agent's models by name, marks a legacy one, and keeps a stored id it does not know (#639, #743)", async ({
		page,
	}) => {
		// Enough rows that the list takes a search field (kit PickerList's SEARCH_FROM).
		const more = ["One", "Two", "Three", "Four"].map((n) => ({
			id: `vendor/fixture-${n.toLowerCase()}`,
			name: `Fixture ${n}`,
			status: "current",
		}));
		await serveHarnesses(
			page,
			[
				{
					...OPENCODE_INSTALLED,
					models: {
						...OPENCODE_MODELS,
						entries: [...OPENCODE_MODELS.entries, ...more],
					},
				},
				...RUNNABLE.slice(1),
			],
			{
				runnable: true,
				harness: "opencode",
				pinned: false,
				pinnedBy: null,
				blockedReason: null,
			},
		);
		await serveHarnessSettings(page, {
			harness: "opencode",
			models: { opencode: "vendor/typed-by-hand" },
		});
		await openModels(page);

		// A stored id the list does not know reads as the id.
		await expect(chip(page)).toHaveAttribute(
			"aria-label",
			"Model: vendor/typed-by-hand · via OpenCode",
		);
		await chip(page).click();
		const typed = await option(
			page,
			"OpenCode",
			"opencode",
			"vendor/typed-by-hand",
		);
		await expect(typed.getByLabel("Not confirmed for OpenCode")).toBeVisible();
		// A legacy model's row says so in its hint.
		await (
			await option(page, "OpenCode", "opencode", "vendor/fixture-old")
		).hover();
		await expect(page.getByTestId("hint").last()).toHaveText("Legacy");
		// Search filters the available models; it is no field to type an id into (#743 §4.1).
		await list(page).getByTestId("picker-search").fill("vendor/brand-new");
		await expect(list(page)).toContainText("No matches");
		await expect(list(page).getByTestId("model-option")).toHaveCount(0);
		await list(page).getByTestId("picker-search").fill("");

		await (
			await option(page, "OpenCode", "opencode", "vendor/fixture-current")
		).click();
		await expect(chip(page)).toHaveAttribute(
			"aria-label",
			"Model: Fixture Current · via OpenCode",
		);
	});

	test("checks one harness's ACP handshake on demand and shows the verdict verbatim (#630)", async ({
		page,
	}) => {
		// The row reads the check the server kept, so the served list takes each check (#1171).
		const machine = RUNNABLE.map((h) => ({ ...h }));
		await serveHarnesses(page, machine, {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
		await openHarnessSettings(page);

		await page.route(
			(url) => url.pathname === "/api/settings/harness/check",
			async (route) => {
				const body = route.request().postDataJSON();
				const result =
					body?.id === "opencode"
						? {
								id: "opencode",
								outcome: "answers-acp",
								detail: "answers ACP",
								hard: false,
							}
						: {
								id: "claude-code",
								outcome: "sign-in-needed",
								detail: "sign in needed (Log in with Claude)",
								hard: false,
							};
				const row = machine.find((h) => h.id === result.id);
				if (row)
					row.checked = {
						at: new Date().toISOString(),
						outcome: result.outcome,
						detail: result.detail,
						// A model the agent runs without a login, so its provider check has an answer.
						servedModel: result.id === "opencode" ? "opencode/fixture" : null,
						effort: null,
						images: false,
					};
				await route.fulfill({
					status: 200,
					contentType: "application/json",
					body: JSON.stringify(result),
				});
			},
		);

		await page.getByTestId("harness-check-opencode").click();
		await expect(page.getByTestId("harness-check-result-opencode")).toHaveText(
			"Ready",
		);

		await page.getByTestId("harness-check-claude-code").click();
		await expect(
			page.getByTestId("harness-check-result-claude-code"),
		).toHaveText("Sign-in needed");
		await expect(page.getByTestId("harness-note-claude-code")).toHaveText(
			"Run claude /login in a terminal, then Check.",
		);
	});

	test("an agent's Permission row names its local default and what its own settings still decide (#673 w21)", async ({
		page,
	}) => {
		const CLAUDE_WITH_DEFAULTS: HarnessFixture = {
			...CLAUDE_INSTALLED,
			localDefault: {
				permission: {
					level: "auto",
					file: "~/.claude/settings.json",
					value: "auto",
				},
			},
		};
		await serveHarnesses(
			page,
			[OPENCODE_INSTALLED, CLAUDE_WITH_DEFAULTS, CODEX_INSTALLED, GROK_MISSING],
			{
				runnable: true,
				harness: "claude-code",
				pinned: false,
				pinnedBy: null,
				blockedReason: null,
			},
		);
		await serveHarnessSettings(page, { harness: "claude-code" });
		await openPermissions(page);

		const row = page.getByTestId("permissions-agent-claude-code");
		await expect(row).toContainText(
			'Auto, from ~/.claude/settings.json ("auto").',
		);
		await expect(row).toContainText(
			"Your ~/.claude/settings.json allow and deny rules, hooks and sandbox apply",
		);
		await expect(
			page.getByTestId("permissions-agent-claude-code-select"),
		).toHaveText("Auto");
	});

	test("updates Permission via PATCH /settings/harness; every option is a level's own name (#673 w21, #907)", async ({
		page,
	}) => {
		await serveHarnesses(page, RUNNABLE, {
			runnable: true,
			harness: "claude-code",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
		const patches: Record<string, unknown>[] = [];
		await serveHarnessSettings(page, { harness: "claude-code" }, patches);
		await openPermissions(page);

		const select = page.getByTestId("permissions-agent-claude-code-select");
		// Unset, the select names the level a run takes, never "Default".
		await expect(select).toHaveText("Full access");
		await select.click();
		await page
			.getByRole("option", { name: "Auto-accept edits", exact: true })
			.click();
		await expect.poll(() => patches.length).toBe(1);
		expect(patches[0]).toEqual({
			accessLevels: { "claude-code": "auto-edits" },
		});
		await expect(
			page.getByTestId("permissions-agent-claude-code"),
		).toContainText("Auto-accept edits, set here.");

		await select.click();
		await expect(page.getByRole("option")).toHaveCount(4);
		await expect(
			page.getByRole("option", { name: "Default", exact: true }),
		).toHaveCount(0);
		await page.keyboard.press("Escape");
	});

	for (const key of ["Enter", "Space"])
		test(`Full access picked with ${key} asks first, on Cancel, and saves only once it is confirmed`, async ({
			page,
		}) => {
			await serveHarnesses(page, RUNNABLE, {
				runnable: true,
				harness: "claude-code",
				pinned: false,
				pinnedBy: null,
				blockedReason: null,
			});
			const patches: Record<string, unknown>[] = [];
			await serveHarnessSettings(
				page,
				{
					harness: "claude-code",
					accessLevels: { "claude-code": "auto-edits" },
				},
				patches,
			);
			await openPermissions(page);
			const select = page.getByTestId("permissions-agent-claude-code-select");
			await expect(select).toHaveText("Auto-accept edits");
			const confirm = page.getByTestId("permissions-full-access-confirm");
			const pickFull = async () => {
				await select.focus();
				await page.keyboard.press(key);
				await expect(page.getByRole("listbox")).toBeVisible();
				await page.keyboard.press("End");
				await expect(
					page.getByRole("option", { name: "Full access", exact: true }),
				).toBeFocused();
				await page.keyboard.press(key);
				await expect(confirm).toBeVisible();
				// Long enough for a late close or a second activation to show.
				await page.waitForTimeout(500);
				await expect(confirm).toBeVisible();
				await expect(
					page.getByTestId("permissions-full-access-confirm-cancel"),
				).toBeFocused();
				expect(patches).toEqual([]);
			};

			await pickFull();
			await page.keyboard.press("Escape");
			await expect(confirm).toBeHidden();
			await expect(select).toBeFocused();
			await expect(select).toHaveText("Auto-accept edits");

			await pickFull();
			await page.getByTestId("permissions-full-access-confirm-ok").focus();
			await page.keyboard.press("Enter");
			await expect(confirm).toBeHidden();
			expect(patches).toEqual([
				{ accessLevels: { "claude-code": "full-access" } },
			]);
			await expect(select).toHaveText("Full access");
		});

	test("renders description line variants for Permission across harnesses (#673 w21)", async ({
		page,
	}) => {
		const CODEX_UNCHECKED: HarnessFixture = {
			...CODEX_INSTALLED,
			checked: {
				at: "2026-10-10T00:00:00Z",
				outcome: "answers-acp",
				detail: "answers ACP",
				servedModel: null,
				effort: null,
				modes: [{ id: "read-only", name: "Ask for approval" }],
				efforts: null,
				images: false,
				sandbox: null,
			},
		};
		const CLAUDE_AUTO_EDIT: HarnessFixture = {
			...CLAUDE_INSTALLED,
			localDefault: {
				permission: {
					level: "auto-edits",
					file: "~/.claude/settings.json",
					value: "acceptEdits",
				},
			},
		};
		await serveHarnesses(
			page,
			[
				OPENCODE_INSTALLED,
				CLAUDE_AUTO_EDIT,
				CODEX_UNCHECKED,
				{ ...GROK_MISSING, installed: true },
			],
			{
				runnable: true,
				harness: "opencode",
				pinned: false,
				pinnedBy: null,
				blockedReason: null,
			},
		);
		await serveHarnessSettings(page, { harness: "opencode" });
		await openPermissions(page);

		// Every agent that can run has its own row, each line in its own words.
		const row = (id: string) => page.getByTestId(`permissions-agent-${id}`);
		await expect(row("opencode")).toContainText(
			"Full access, PrismaLens's pick. OpenCode has per-tool rules, not one permission level.",
		);
		await expect(row("opencode")).toContainText(
			"Your opencode.json rules stay; PrismaLens sets each tool's catch-all for the level.",
		);
		// Codex without workspace-write in its checked modes.
		await expect(row("codex")).toContainText(
			"This codex-acp runs Ask always and Auto-accept edits in the same mode, Ask for approval; edits inside the copy need no ask.",
		);
		// Claude Code maps its acceptEdits setting to Auto-accept edits.
		await expect(row("claude-code")).toContainText(
			'Auto-accept edits, from ~/.claude/settings.json ("acceptEdits").',
		);
		await expect(row("claude-code")).toContainText(
			"Your ~/.claude/settings.json allow and deny rules, hooks and sandbox apply, as in your terminal.",
		);
		await expect(row("grok")).toContainText(
			"Full access, PrismaLens's pick. Grok Build has no modes.",
		);
	});
});

/**
 * Design evidence for the frontend gate (AGENTS.md). Element-scoped rather than
 * full-page: the changed surface is the card, and a narrow frame keeps the
 * committed PNGs clear of the chrome around it.
 */
test.describe("Design evidence (#501/#609)", () => {
	test("settings card: default, dark, empty and error states", async ({
		page,
		baseURL,
	}) => {
		test.setTimeout(90_000);

		await serveHarnessSettings(page, { harness: "auto" });

		const themeOnly = async (theme: "light" | "dark") => {
			await page
				.context()
				.addCookies([
					{ name: "prismalens-theme", value: theme, url: baseURL as string },
				]);
		};

		const renderCard = async (
			theme: "light" | "dark",
			harnesses: HarnessFixture[] | "error",
		) => {
			await themeOnly(theme);
			if (harnesses === "error") {
				await failHarnesses(page);
			} else {
				await serveHarnesses(page, harnesses, {
					runnable: harnesses === RUNNABLE,
					harness: harnesses === RUNNABLE ? "opencode" : null,
					pinned: false,
					pinnedBy: null,
					blockedReason: harnesses === RUNNABLE ? null : NO_HARNESS_REASON,
				});
			}
			await page.goto("/settings?tab=agent");
			await expect(page.locator("html")).toHaveClass(new RegExp(theme));
			await expect(card(page)).toBeVisible({ timeout: 15_000 });
			await page.unroute(isHarnessesUrl);
		};

		await renderCard("light", RUNNABLE);
		await renderCard("dark", RUNNABLE);
		await renderCard("light", NOTHING);
		await renderCard("light", "error");
	});

	test("agent page and Add agent dialog, light and dark (#907)", async ({
		page,
		baseURL,
	}, testInfo) => {
		test.setTimeout(90_000);
		await serveHarnessSettings(page, {
			harness: "opencode",
			envNames: { opencode: ["OPENROUTER_API_KEY"] },
		});
		const opencode: HarnessFixture = {
			...OPENCODE_INSTALLED,
			envVars: [
				{ name: "ANTHROPIC_API_KEY", state: "unset" },
				{ name: "OPENAI_API_KEY", state: "env" },
				{ name: "OPENROUTER_API_KEY", state: "set", inEnv: true },
			],
		};
		await serveHarnesses(page, [opencode, ...RUNNABLE.slice(1)], {
			runnable: true,
			harness: "opencode",
			pinned: false,
			pinnedBy: null,
			blockedReason: null,
		});
		for (const theme of ["light", "dark"] as const) {
			await page
				.context()
				.addCookies([
					{ name: "prismalens-theme", value: theme, url: baseURL as string },
				]);
			await page.goto("/settings?tab=agent&agent=opencode");
			await expect(page.locator("html")).toHaveClass(new RegExp(theme));
			await expect(page.getByTestId("agent-detail")).toBeVisible({
				timeout: 15_000,
			});
			// A stored key the host has too says so (#911).
			await expect(
				page
					.getByTestId("env-row-OPENROUTER_API_KEY")
					.getByTestId("env-overrides"),
			).toHaveText("Overrides the environment");
			await page.screenshot({
				path: testInfo.outputPath(`agent-page-${theme}.png`),
				fullPage: true,
				animations: "disabled",
			});
			await page.goto("/settings?tab=agent");
			await page.getByTestId("harness-add-agent").first().click();
			await expect(page.getByTestId("add-agent-dialog")).toBeVisible();
			await page.screenshot({
				path: testInfo.outputPath(`add-agent-${theme}.png`),
				animations: "disabled",
			});
		}
	});
});
