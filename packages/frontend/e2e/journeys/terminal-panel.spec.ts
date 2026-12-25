// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/terminal

import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";
import { hideQueryDevtools } from "./live-stream-fixtures";

/**
 * The terminal in the layout's bottom panel (#931). The suite's browser reaches
 * the API through Vite, which the host check refuses, so availability is served
 * as the host's answer; these assert up to the staged line, not a live shell.
 * New thread is the page: it needs no thread, and Settings has no terminal of its own.
 */

// The release flow refreshes the bundled registry, so the pinned version is read, not typed.
const AUGGIE_COMMAND: string = (
	JSON.parse(
		readFileSync(
			new URL(
				"../../../@prismalens/config/src/acp-registry.json",
				import.meta.url,
			),
			"utf8",
		),
	) as { id: string; install: string[] }[]
).find((entry) => entry.id === "auggie")?.install[0] as string;

async function asHost(page: Page) {
	await page.route(
		(url) => url.pathname === "/api/terminal/availability",
		(route) =>
			route.fulfill({
				status: 200,
				contentType: "application/json",
				body: JSON.stringify({ available: true }),
			}),
	);
}

async function openNew(page: Page, width: number) {
	await page.setViewportSize({ width, height: 900 });
	await hideQueryDevtools(page);
	await asHost(page);
	await page.goto("/new");
	await newLoaded(page);
}

// The sidebar draws before the layout's key listener is attached; the page is after it.
async function newLoaded(page: Page) {
	await expect(page.getByTestId("new-thread-page")).toBeVisible({
		timeout: 15_000,
	});
	await expect(page.getByTestId("list-search")).toBeVisible();
}

async function openRegistryChip(page: Page) {
	await page.goto("/settings?tab=agent");
	await expect(page.getByTestId("harness-settings")).toBeVisible({
		timeout: 15_000,
	});
	await page.getByTestId("harness-add-agent").first().click();
	await page.getByTestId("acp-registry-search").fill("auggie");
	await page.getByTestId("acp-registry-entry").first().click();
	return page.getByTestId("acp-registry-install").first();
}

/** A thread whose only run has ended after one command. */
async function endedThread(
	page: Page,
	agents: { install: (binaries: string[], session: string) => void },
	title: string,
) {
	agents.install(["claude-agent-acp"], "claude");
	await page.request.post("/api/settings/harness/check", {
		data: { id: "claude-code" },
	});
	await page.request.patch("/api/settings/harness", {
		data: { harness: "claude-code" },
	});
	const started = await page.request.post("/api/threads", {
		data: {
			subject: { kind: "none" },
			text: `${title} fake-session:success`,
		},
	});
	expect(started.status(), await started.text()).toBe(200);
	const { investigationId: id } = await started.json();
	await expect
		.poll(
			async () =>
				(await (await page.request.get(`/api/threads/${id}`)).json()).status,
			{ timeout: 30_000 },
		)
		.toBe("completed");
	return id as string;
}

test.describe("Terminal panel (#931)", () => {
	test("Ctrl+` and the palette show and hide it, and it stays open across a reload", async ({
		page,
	}) => {
		await openNew(page, 1440);
		const panel = page.getByTestId("panel-bottom");
		await expect(panel).toHaveCount(0);

		await page.keyboard.press("Control+Backquote");
		await expect(panel.getByTestId("terminal-panel")).toBeVisible();
		await page.keyboard.press("Control+Backquote");
		await expect(panel).toHaveCount(0);

		await page.keyboard.press("Control+k");
		await page.getByTestId("thread-search-action-terminal").click();
		await expect(panel.getByTestId("terminal-panel")).toBeVisible();

		await page.reload();
		await newLoaded(page);
		await expect(panel.getByTestId("terminal-panel")).toBeVisible();
		await panel
			.getByTestId("terminal-panel")
			.getByRole("button", { name: "Hide the terminal" })
			.click();
		await expect(panel).toHaveCount(0);
	});

	test("a thread's header button shows and hides it", async ({
		page,
		agents,
		unique,
	}) => {
		test.setTimeout(90_000);
		const id = await endedThread(page, agents, unique("TerminalToggle"));
		await page.setViewportSize({ width: 1440, height: 900 });
		await hideQueryDevtools(page);
		await asHost(page);
		await visit(page, `/threads/${id}`);
		const panel = page.getByTestId("panel-bottom");
		const toggle = page.getByTestId("terminal-toggle");
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await expect(toggle).toHaveAttribute("aria-label", "Show the terminal");
		await toggle.click();
		await expect(panel.getByTestId("terminal-panel")).toBeVisible();
		await expect(toggle).toHaveAttribute("aria-expanded", "true");
		await expect(toggle).toHaveAttribute("aria-label", "Hide the terminal");
		await toggle.click();
		await expect(panel).toHaveCount(0);
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await expect(toggle).toHaveAttribute("aria-label", "Show the terminal");
	});

	test("a command's Run in terminal shows with the panel closed, opens it and stages the command", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1440, height: 900 });
		await hideQueryDevtools(page);
		await asHost(page);
		const chip = await openRegistryChip(page);
		await expect(page.getByTestId("panel-bottom")).toHaveCount(0);
		await chip.getByTestId("run-in-terminal").click();

		const draft = page
			.getByTestId("panel-bottom")
			.getByTestId("terminal-draft")
			.locator("input");
		await expect(draft).toHaveValue(AUGGIE_COMMAND);
		await expect(page.getByTestId("add-agent-dialog")).toHaveCount(0);
		await expect(draft).toBeFocused();

		// Settings shows the terminal for that press only: the next page has none.
		await page.getByTestId("settings-nav-general").click();
		await expect(page.getByTestId("settings-title")).toHaveText("General");
		await expect(page.getByTestId("panel-bottom")).toHaveCount(0);
	});

	test("390 px: a command has Copy and no Run in terminal", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 844 });
		await hideQueryDevtools(page);
		await asHost(page);
		const chip = await openRegistryChip(page);
		await expect(chip).toBeVisible();
		await expect(chip.getByRole("button", { name: /copy/i })).toBeVisible();
		await expect(chip.getByTestId("run-in-terminal")).toHaveCount(0);
		await expect(page.getByTestId("panel-bottom")).toHaveCount(0);
	});

	test("a run's step command has Run in terminal in the expanded step", async ({
		page,
		agents,
		unique,
	}) => {
		test.setTimeout(90_000);
		const id = await endedThread(page, agents, unique("TerminalStepCommand"));

		await page.setViewportSize({ width: 1440, height: 900 });
		await hideQueryDevtools(page);
		await asHost(page);
		await visit(page, `/threads/${id}`);
		await page.getByTestId("turn-fold").click();
		const folded = page.getByTestId("tools-expand").first();
		const step = page.getByTestId("step").first();
		await expect(folded.or(step).first()).toBeVisible();
		if (await folded.isVisible()) await folded.click();
		await expect(step).toBeVisible();
		await expect(step.getByTestId("run-in-terminal")).toHaveCount(0);
		await step.getByTestId("step-toggle").click();
		const chip = step.getByTestId("step-command");
		await expect(chip.getByRole("button", { name: /copy/i })).toBeVisible();
		await chip.getByTestId("run-in-terminal").click();

		const draft = page
			.getByTestId("panel-bottom")
			.getByTestId("terminal-draft")
			.locator("input");
		await expect(draft).toHaveValue("git log --oneline -5");
		await expect(draft).toBeFocused();
	});
});
