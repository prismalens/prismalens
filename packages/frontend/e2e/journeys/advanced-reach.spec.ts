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
import { detail, waitFor } from "../steps/product";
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

	test("the palette's Go to Operations, then New, logs a manual incident, and the palette then offers an Incidents tab", async ({
		page,
	}) => {
		await page.goto("/new");
		await expect(page.getByTestId("home")).toBeVisible();
		await page.keyboard.press("Control+k");
		const palette = page.getByTestId("thread-search");
		await expect(palette.getByTestId("palette-tab-incidents")).toHaveCount(0);
		await palette.getByTestId("thread-search-input").fill("Go to Operations");
		await palette
			.getByTestId("thread-search-place")
			.filter({ hasText: "Go to Operations" })
			.click();
		await expect(page).toHaveURL(/\/incidents$/);

		await page.getByTestId("create-incident-button").click();
		await expect(page).toHaveURL(/\/new\?.*incident=true/);
		await expect(page.getByTestId("composer-incident")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		const title = `Checkout returns 502 ${Date.now()}`;
		await page.getByTestId("composer-input").fill(title);
		await page.getByTestId("composer-input").press("Enter");
		await expect(page).toHaveURL(/\/incidents\/[0-9a-f-]{36}/, {
			timeout: 30_000,
		});
		const list = (await (
			await page.request.get("/api/incidents?limit=10")
		).json()) as {
			data: { title: string }[];
		};
		expect(list.data.map((i) => i.title)).toContain(title);

		await page.goto("/new");
		await page.keyboard.press("Control+k");
		await expect(page.getByTestId("palette-tab-incidents")).toBeVisible();
	});

	test("Triggers shows the webhook address and its copy buttons", async ({
		page,
	}) => {
		await page.goto("/settings?tab=triggers");
		await expect(page.getByTestId("automation-page")).toBeVisible();
		await page.getByText("Webhook address").click();
		await expect(page.getByTestId("alerts-copy-url")).toBeVisible();
		await expect(page.getByText(/\/api\/webhooks\/prometheus/)).toBeVisible();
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

	test("Settings, Alert intake: Send a test alert for the fixture opens an incident and starts an investigation", async ({
		page,
	}) => {
		const project = await addFixtureProject(page);
		await page.request.post("/api/settings/harness/check", {
			data: { id: "opencode" },
		});
		await page.goto("/settings?tab=alert-intake");
		const intake = page.getByTestId("alert-intake-test");
		await expect(intake.getByTestId("test-alert-one")).toHaveText(project.name);
		await intake.getByTestId("send-test-alert-button").click();
		await expect(page).toHaveURL(/\/incidents\/[0-9a-f-]{36}/, {
			timeout: 30_000,
		});
		const id = new URL(page.url()).pathname.split("/")[2] ?? "";
		const run = await waitFor(async () => {
			const found = (await detail(page, id)).investigations?.[0];
			return found ?? undefined;
		}, "a run for the test alert's incident");
		expect(run.id).toMatch(/^[0-9a-f-]{36}$/);

		// Let the incident's Git history finish saving before teardown deletes the service.
		await expect
			.poll(async () => {
				const changes = await page.request.get(`/api/incidents/${id}/changes`);
				return changes.json();
			})
			.toMatchObject({
				incidentId: id,
				refreshing: false,
				sources: [{ repositoryId: project.id, status: "ok" }],
			});
	});

	test("Triggers lists Pull alerts only after an Alertmanager source is added", async ({
		page,
		alertmanager,
	}) => {
		await page.goto("/settings?tab=triggers");
		await expect(page.getByTestId("automation-page")).toBeVisible();
		await expect(page.getByText("Pull alerts", { exact: true })).toHaveCount(0);

		await page.goto("/settings?tab=alert-intake");
		await page.getByTestId("add-source").click();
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

		await page.goto("/settings?tab=triggers");
		await expect(page.getByText("Pull alerts", { exact: true })).toBeVisible();
	});
});
