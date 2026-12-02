// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

/**
 * First use (#1239 §1): open, Add project, Local folder, the chip reads "<Agent> ready" with no
 * click, type, Send, reply. A fresh workspace (Factory reset), Codex's fake on PATH, which no check
 * has read, one fixture git folder. Zero incidents and zero services, and no app-owned word for
 * an incident, alert, service or webhook on any resting state of the path.
 * @reset-data: the first step factory-resets the stack, so it runs alone after the rest (playwright.config.ts).
 */
import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { defaultAgent, escapeRegExp } from "./default-agent";
import {
	advancedWordsOn,
	fixtureRepo,
	installUncheckedAgent,
	resetWorkspace,
} from "./fresh-workspace";

const PROMPT = "Name the file in this folder";

test.describe("First use on a fresh workspace (#1239)", {
	tag: "@reset-data",
}, () => {
	test.use({ viewport: { width: 1440, height: 900 } });
	// A check lasts for the stack's life (installUncheckedAgent): a retry cannot start unchecked.
	test.describe.configure({ retries: 0 });

	test.beforeEach(async ({ page }) => {
		// A fresh browser context: the pairing cookie stays, the localStorage the pair step left
		// (it ran on a demo-seeded stack, which latched the Operations door) goes.
		await page.addInitScript(() => {
			if (sessionStorage.getItem("pl-e2e-fresh")) return;
			sessionStorage.setItem("pl-e2e-fresh", "1");
			localStorage.clear();
		});
		await resetWorkspace(page);
	});

	test("opens on /new with the Triggers and Projects doors; an unchecked agent's chip reaches ready with no click; Add project, Local folder, Send opens the thread with the reply verbatim and no incident or service exists", async ({
		page,
		agents,
	}) => {
		const agent = await installUncheckedAgent(page, agents);
		const dir = fixtureRepo("workbench");
		await page.goto("/");
		await expect(page).toHaveURL(/\/new$/);
		await expect(page.getByTestId("home")).toBeVisible();

		const plain = [
			"nav-new",
			"nav-search",
			"nav-settings",
			"nav-usage",
			"nav-terminal",
		];
		const doors = await page
			.getByTestId("sidebar")
			.locator('[data-testid^="nav-"]:visible')
			.evaluateAll((els) =>
				els.map((el) => el.getAttribute("data-testid") ?? ""),
			);
		expect(
			doors.filter((id) => !plain.includes(id) && !/-(count|dot)$/.test(id)),
		).toEqual(["nav-automation", "nav-projects"]);
		await expect(page.getByTestId("nav-incidents")).toBeHidden();
		await expect(page.getByTestId("nav-alerts")).toHaveCount(0);
		await expect(page.getByTestId("nav-threads")).toBeHidden();

		// The one agent on PATH is the one Auto picks, and the chip names it.
		const picked = await defaultAgent(page);
		expect(picked.id, "Auto picks the only agent on PATH").toBe(agent.id);
		const chip = page.getByTestId("composer-agent-ready");
		await expect(chip).toHaveAttribute("data-state", "ready", {
			timeout: 30_000,
		});
		await expect(chip).toHaveAccessibleName(
			new RegExp(`^Agent: ${escapeRegExp(picked.label)} ready$`),
		);
		await expect(page.getByTestId("composer-add-project")).toHaveText(
			"Add project",
		);

		await page.getByTestId("composer-subject").click();
		await expect(page.getByRole("option")).toHaveText([
			"No project",
			"Add project",
		]);
		await page.getByRole("option", { name: "Add project" }).click();
		const dialog = page.getByTestId("add-project-dialog");
		await expect(dialog).toContainText("Local folder");
		await dialog.getByTestId("add-project-source").fill(dir);
		await dialog.getByTestId("add-project-submit").click();
		await expect(dialog).toBeHidden();
		await expect(page.getByTestId("composer-subject")).toContainText(
			"workbench",
		);
		await expect(chip).toHaveAttribute("data-state", "ready");

		await page.getByTestId("composer-input").fill(PROMPT);
		await page.getByTestId("composer-send").click();
		await expect(page).toHaveURL(/\/threads\/[^/]+$/);
		const threadId = new URL(page.url()).pathname.split("/").pop();
		// A run that ended before the page opened folds its work, so the answer is the one line every open shows.
		await expect(page.getByTestId("transcript-prose").last()).toHaveText(
			"The p99 rise follows d37d888, which dropped the index the book list query uses.",
			{ timeout: 30_000 },
		);
		const run = await page.request.get(`/api/investigations/${threadId}`);
		expect((await run.json()).harness, "the run ran on the chip's agent").toBe(
			agent.id,
		);

		const incidents = await page.request.get("/api/incidents/stats");
		expect((await incidents.json()).total).toBe(0);
		const services = await page.request.get("/api/services?limit=1");
		expect((await services.json()).total).toBe(0);
		const harnesses = (await (
			await page.request.get("/api/settings/harnesses")
		).json()) as {
			harnesses: { id: string; checked: { outcome: string } | null }[];
		};
		expect(
			harnesses.harnesses.find((h) => h.id === agent.id)?.checked?.outcome,
		).toBe("answers-acp");
	});

	test("no resting state of the path names an incident, alert, service or webhook", async ({
		page,
	}) => {
		const dir = fixtureRepo("workbench");
		await page.goto("/new");
		await expect(page.getByTestId("composer-add-project")).toBeVisible();

		expect(await advancedWordsOn(page), "Home").toEqual([]);

		await page.getByTestId("composer-subject").click();
		await expect(page.getByRole("option")).toHaveText([
			"No project",
			"Add project",
		]);
		expect(await advancedWordsOn(page), "Home, subject menu").toEqual([]);

		await page.getByRole("option", { name: "Add project" }).click();
		const dialog = page.getByTestId("add-project-dialog");
		await expect(dialog).toBeVisible();
		expect(await advancedWordsOn(page), "Add project dialog").toEqual([]);
		await dialog.getByTestId("add-project-source").fill(dir);
		await dialog.getByTestId("add-project-submit").click();
		await expect(dialog).toBeHidden();

		const { data } = (await (
			await page.request.get("/api/repositories?limit=100")
		).json()) as { data: { id: string; fullName: string }[] };
		const project = data.find((r) => r.fullName === "workbench");
		expect(project?.fullName, "the fixture is a project").toBe("workbench");
		await page.goto(`/projects/${project?.id}`);
		await expect(page.getByTestId("project-page")).toBeVisible();
		expect(await advancedWordsOn(page), "project page").toEqual([]);

		await page.goto("/new");
		await expect(page.getByTestId("composer-subject")).toContainText(
			"workbench",
		);
		await page.getByTestId("composer-input").fill(PROMPT);
		await page.getByTestId("composer-send").click();
		await expect(page).toHaveURL(/\/threads\/[^/]+$/);
		await expect(page.getByTestId("transcript-prose").first()).toBeVisible({
			timeout: 30_000,
		});
		expect(await advancedWordsOn(page), "thread page").toEqual([]);

		await page.getByTestId("nav-automation").hover();
		const tip = page.getByRole("tooltip").first();
		await expect(tip).toContainText("What starts threads");
		await expect(tip).not.toContainText(/alert|webhook/i);
	});

	test("Triggers lists no Pull alerts row and no Watch a service template, and the palette has no Incidents or Alerts tab, until there is something to pull, watch or find", async ({
		page,
	}) => {
		await page.goto("/automation");
		await expect(page.getByTestId("automation-page")).toBeVisible();
		await expect(page.getByText(/Pull alerts/)).toHaveCount(0);
		await expect(page.getByText("Watch a service")).toHaveCount(0);

		await page.keyboard.press("Control+k");
		await expect(page.getByTestId("palette-tab-all")).toBeVisible();
		const names = await page
			.getByTestId("palette-tabs")
			.getByRole("tab")
			.allTextContents();
		expect(names).not.toContain("Incidents");
		expect(names).not.toContain("Alerts");

		// Tab walks the tabs that are drawn, in order, and wraps.
		const selected = page
			.getByTestId("palette-tabs")
			.locator('[role="tab"][aria-selected="true"]');
		const exactly = (name: string) => new RegExp(`^${name}$`);
		await selected.filter({ hasText: exactly(names[0] ?? "") }).waitFor();
		// waitFor times out, failing the test, when a Tab lands on any tab but the next drawn one.
		for (const next of [...names.slice(1), names[0] ?? ""]) {
			await page.keyboard.press("Tab");
			await selected.filter({ hasText: exactly(next) }).waitFor();
		}
	});
});
