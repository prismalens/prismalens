// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:incidents/investigation

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { hideQueryDevtools } from "./live-stream-fixtures";
import { settled } from "./settled";
import { investigateButton } from "./verb";

/**
 * #521 — one readiness verdict for the investigation affordance.
 *
 * The incident band and the box under the cards used to each derive
 * their own boolean from `activeProvider` (and later from
 * `harnesses.some(runnable)`). Both are "someone picked something", not "a run
 * would start": the per-harness rows answer "if you PINNED this one", so a
 * runnable row sitting next to an unrunnable pin read as ready.
 *
 * The falsifier this locks down: a provider IS selected, the gate refuses, and
 * both surfaces say unavailable AND say why. The reason is the server's
 * words — these specs assert the exact string travels, because a disabled button
 * with no explanation is the half-fix.
 *
 * The dashboard's own panel used to be a third surface here; it is gone (the
 * Command Center screen was deleted), so this file no longer opens it.
 */

/**
 * A real gate message: anthropic is active with a model and a key, but the
 * harness is pinned to deepagents, which speaks only the OpenAI protocol. The
 * claude-code ROW is runnable, which is exactly what the old predicate saw.
 */
const PROTOCOL_MISMATCH_REASON =
	'Harness "deepagents" only supports OpenAI-protocol providers ' +
	'(openai/ollama/custom); active provider is "anthropic". ' +
	"Switch provider or set PRISMALENS_HARNESS to a harness that " +
	"supports it (e.g. claude-code for anthropic).";

const NO_MODELS = {
	source: "catalogue",
	asOf: "2026-09-23T00:00:00Z",
	entries: [],
};

/** An installed row next to the blocked selection: a runnable row is not a verdict. */
const RUNNABLE_ROW = {
	id: "claude-code",
	label: "Claude Code",
	binary: "claude-agent-acp",
	installed: true,
	tested: null,
	install: "npm i -g @agentclientprotocol/claude-agent-acp",
	defaultModel: null,
	modelVia: "env",
	loginHint: "`claude /login`",
	models: NO_MODELS,
};

const MISMATCHED_ROW = {
	id: "deepagents",
	label: "deepagents",
	binary: "deepagents-acp",
	installed: true,
	tested: null,
	install: "pip install deepagents-acp",
	defaultModel: null,
	modelVia: "unsupported",
	loginHint: "`OPENAI_API_KEY` in env",
	models: NO_MODELS,
};

async function serveUnrunnableSelection(page: Page): Promise<void> {
	await page.route("**/api/settings/harnesses", async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({
				harnesses: [RUNNABLE_ROW, MISMATCHED_ROW],
				selection: {
					runnable: false,
					harness: "deepagents",
					pinned: false,
					pinnedBy: null,
					blockedReason: PROTOCOL_MISMATCH_REASON,
				},
			}),
		});
	});
}

async function serveRunnableSelection(page: Page): Promise<void> {
	await page.route("**/api/settings/harnesses", async (route) => {
		await route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify({
				harnesses: [RUNNABLE_ROW, MISMATCHED_ROW],
				selection: {
					runnable: true,
					harness: "claude-code",
					pinned: false,
					pinnedBy: null,
					blockedReason: null,
				},
			}),
		});
	});
}

async function failHarnesses(page: Page): Promise<void> {
	await page.route("**/api/settings/harnesses", async (route) => {
		await route.fulfill({
			status: 500,
			contentType: "application/json",
			body: JSON.stringify({ message: "harness probe failed" }),
		});
	});
}

async function createIncident(page: Page, title: string): Promise<string> {
	const created = await page.request.post("/api/incidents", {
		data: { title },
	});
	expect(created.ok()).toBeTruthy();
	const incident: { id: string } = await created.json();
	return incident.id;
}

async function setTheme(page: Page, theme: "light" | "dark"): Promise<void> {
	await page.emulateMedia({ colorScheme: theme });
	await page.evaluate((value) => {
		document.cookie = `prismalens-theme=${value}; path=/; max-age=31536000`;
	}, theme);
	await page.reload();
	await expect(page.locator("html")).toHaveClass(new RegExp(theme));
}

/**
 * The box's own Investigate button, docked under the incident's cards, found
 * by test id.
 */
function boxInvestigateButton(page: Page) {
	return investigateButton(page);
}

test.describe("#521 — the investigation affordance follows the server's gate", () => {
	test.beforeEach(({ page }) => hideQueryDevtools(page));

	test("the band and the box say unavailable with the same reason", async ({
		page,
	}) => {
		await serveUnrunnableSelection(page);
		const id = await createIncident(page, `Readiness probe ${Date.now()}`);

		// On the overview page, overview-composer investigate button is disabled with the reason
		await page.goto(`/incidents/${id}`);
		await expect(
			page.getByTestId("crumb-incident").filter({ hasText: /Readiness probe/ }),
		).toBeVisible({
			timeout: 15_000,
		});
		await expect(await boxInvestigateButton(page)).toBeDisabled({
			timeout: 15_000,
		});
		await expect(page.getByTestId("composer-blocked")).toContainText(
			PROTOCOL_MISMATCH_REASON,
		);

		// On the conversation draft, the box is also disabled with the same reason
		await page.goto(`/incidents/${id}/conversation?investigation=new`);
		await expect(await boxInvestigateButton(page)).toBeDisabled();
		await expect(page.getByTestId("composer-blocked")).toContainText(
			PROTOCOL_MISMATCH_REASON,
		);
	});

	test("a runnable selection enables both affordances", async ({ page }) => {
		await serveRunnableSelection(page);
		const title = `Runnable probe ${Date.now()}`;
		const id = await createIncident(page, title);

		await page.goto(`/incidents/${id}`);
		await expect(await boxInvestigateButton(page)).toBeEnabled({
			timeout: 15_000,
		});
		await page.goto(`/incidents/${id}/conversation?investigation=new`);
		await expect(await boxInvestigateButton(page)).toBeEnabled({
			timeout: 15_000,
		});
	});

	test("a failed harness probe blocks the affordance rather than opening it", async ({
		page,
	}) => {
		await failHarnesses(page);
		const id = await createIncident(page, `Probe failure ${Date.now()}`);

		await page.goto(`/incidents/${id}/conversation`);
		await expect(await boxInvestigateButton(page)).toBeDisabled({
			timeout: 15_000,
		});
		await expect(
			page.getByText("Could not check agent status").first(),
		).toBeVisible();
	});

	// One test per state: each pays only its own page loads. As one test, the
	// four states' reloads summed past the 30 s test timeout on CI (#807).
	test("design evidence: default and dark", async ({ page }) => {
		// Default (light) — the incident-detail header, provider selected, gate
		// refusing. The dashboard panel this used to photograph is gone (the
		// Command Center screen was deleted); the header carries the same verdict.
		await serveUnrunnableSelection(page);
		const title = `Readiness evidence ${Date.now()}`;
		const id = await createIncident(page, title);
		await page.goto(`/incidents/${id}/conversation`);
		await expect(
			page.getByTestId("crumb-incident").filter({ hasText: new RegExp(title) }),
		).toBeVisible({ timeout: 15_000 });
		await setTheme(page, "light");
		await expect(await boxInvestigateButton(page)).toBeDisabled({
			timeout: 15_000,
		});
		await settled(page);

		// Dark — the same surface, same verdict.
		await setTheme(page, "dark");
		await expect(await boxInvestigateButton(page)).toBeDisabled({
			timeout: 15_000,
		});
		await settled(page);
	});

	test("design evidence: empty", async ({ page }) => {
		// The incident has no run, so the overview says so and the blocked
		// draft is the only way to start one.
		await serveUnrunnableSelection(page);
		const id = await createIncident(page, `Readiness empty ${Date.now()}`);
		await page.goto(`/incidents/${id}`);
		await setTheme(page, "light");
		await expect(page.getByTestId("incident-blank")).toContainText(
			"What do you know so far?",
			{
				timeout: 15_000,
			},
		);
		await expect(await boxInvestigateButton(page)).toBeDisabled();
		await page.goto(`/incidents/${id}/conversation?investigation=new`);
		await expect(await boxInvestigateButton(page)).toBeDisabled();
		await settled(page);
	});

	test("design evidence: error", async ({ page }) => {
		// The harness probe itself fails, so the gate stays shut and says so.
		await failHarnesses(page);
		const id = await createIncident(page, `Readiness error ${Date.now()}`);
		await page.goto(`/incidents/${id}/conversation`);
		await setTheme(page, "light");
		await expect(
			page.getByText("Could not check agent status").first(),
		).toBeVisible({ timeout: 15_000 });
		await settled(page);
	});
});
