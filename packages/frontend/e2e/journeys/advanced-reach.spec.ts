// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:settings

/**
 * Advanced surfaces on a fresh workspace (#1239 §2): none is a door or a word on the first-use
 * path, and each is still reachable from its home before it is earned. Same fresh setup as
 * first-use.spec.ts, with a fixture git folder added as a project.
 * @reset-data: the first step factory-resets the stack, so it runs alone after the rest (playwright.config.ts).
 */
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { ensureService, waitFor } from "../steps/product";
import {
	fixtureRepo,
	openMakeService,
	resetWorkspace,
} from "./fresh-workspace";

interface Project {
	id: string;
	name: string;
}

/** The fixture folder as a project, added the way Add project saves it. */
async function addFixtureProject(page: Page): Promise<Project> {
	const dir = fixtureRepo("workbench");
	const added = await page.request.post("/api/repositories/source", {
		data: { source: dir },
	});
	expect(added.ok(), await added.text()).toBe(true);
	const repo = (await added.json()) as { id: string; fullName: string };
	return { id: repo.id, name: repo.fullName };
}

test.describe("Advanced surfaces on a fresh workspace (#1239)", {
	tag: "@reset-data",
}, () => {
	test.use({ viewport: { width: 1440, height: 900 } });

	test.beforeEach(async ({ page }) => {
		await page.addInitScript(() => {
			if (sessionStorage.getItem("pl-e2e-fresh")) return;
			sessionStorage.setItem("pl-e2e-fresh", "1");
			localStorage.clear();
		});
		await resetWorkspace(page);
	});

	test("Home logs a manual incident, and the palette then offers an Incidents tab", async ({
		page,
	}) => {
		const service = await ensureService(page, { name: "checkout" });
		await page.goto(`/new?service=${service}`);
		await expect(page.getByTestId("home")).toBeVisible();
		await page.keyboard.press("Control+k");
		const palette = page.getByTestId("thread-search");
		await expect(palette).toBeVisible();
		await expect(palette.getByTestId("palette-tab-incidents")).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(palette).toBeHidden();
		await page.getByTestId("composer-input").fill("/no");
		await page.getByTestId("composer-slash-note").click();
		await expect(page.getByTestId("composer-note")).toHaveText("Note only");
		await expect(page.getByTestId("composer-incident")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		const title = `Checkout returns 502 ${Date.now()}`;
		await page.getByTestId("composer-input").fill(title);
		await page.getByTestId("composer-input").press("Enter");
		await expect(page).toHaveURL(/\/incidents\/[0-9a-f-]{36}\/conversation$/, {
			timeout: 30_000,
		});
		const list = (await (
			await page.request.get("/api/incidents?limit=10")
		).json()) as {
			data: { title: string }[];
		};
		expect(list.data.map((i) => i.title)).toContain(title);

		await expect(page.getByTestId("crumb-incident")).toContainText(title);
		await page.getByTestId("incident-back").click();
		await expect(page).toHaveURL(/\/new$/);
		await page.keyboard.press("Control+k");
		await expect(page.getByTestId("palette-tab-incidents")).toBeVisible();
	});

	test("Projects, Services, Make it a service on the fixture, named checkout-api, shows service=checkout-api and links the project", async ({
		page,
	}) => {
		const project = await addFixtureProject(page);
		await page.goto("/settings?tab=triggers");
		await expect(page.getByText("Watch a service")).toHaveCount(0);

		const form = await openMakeService(page, project.name);
		await form.getByTestId("make-service-name").fill("checkout-api");
		await expect(form.getByTestId("make-service-label")).toContainText(
			"service=checkout-api",
		);
		await form.getByTestId("make-service-submit").click();

		const made = await waitFor(async () => {
			const { data } = (await (
				await page.request.get("/api/services?limit=100")
			).json()) as { data: { id: string; name: string }[] };
			return data.find((s) => s.name === "checkout-api");
		}, "a service named checkout-api");
		await expect
			.poll(
				async () => {
					const repo = (await (
						await page.request.get(`/api/repositories/${project.id}`)
					).json()) as { services: { serviceId: string }[] };
					return repo.services.map((s) => s.serviceId);
				},
				{ timeout: 15_000 },
			)
			.toEqual([made.id]);

		await page.goto("/settings?tab=triggers");
		await expect(page.getByText("Watch a service")).toBeVisible();
	});

	test("Sources tests and saves a working Alertmanager connection", async ({
		page,
		alertmanager,
	}) => {
		await page.goto("/settings?tab=sources");
		await page.getByTestId("sources-add").click();
		const dialog = page.getByTestId("add-source-dialog");
		await dialog.getByTestId("source-kind-alertmanager").click();
		await dialog.getByRole("button", { name: "Next" }).click();
		await dialog.getByTestId("source-url").fill(alertmanager.url);
		await dialog.getByTestId("source-name").fill("Fixture Alertmanager");
		await dialog.getByTestId("source-credential-kind").click();
		await page.getByRole("option", { name: "No credential" }).click();
		await dialog.getByTestId("source-test").click();
		await expect(dialog.getByTestId("source-test-word")).toHaveText(
			"Connected",
			{ timeout: 20_000 },
		);
		await dialog.getByTestId("source-save").click();
		await expect(dialog).toBeHidden({ timeout: 20_000 });
		const row = page
			.getByTestId("source-row")
			.filter({ hasText: "Fixture Alertmanager" });
		await expect(row.getByTestId("source-state")).toHaveText("Connected");
	});
});
