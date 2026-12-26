// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:home @area:settings

import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { settled, trackRequests } from "./settled";

const TELEMETRY_PATH = "/api/settings/telemetry";
type Choice = "on" | "off";
interface TelemetryFixture {
	choice?: Choice | null;
	forcedOff?: boolean;
	failWrite?: boolean;
	recentlySent?: Array<{ payload: Record<string, unknown> }>;
}

// A real opt-in would post usage data from a browser test.
async function serveTelemetry(
	page: Page,
	{
		choice: initialChoice = null,
		forcedOff = false,
		failWrite = false,
		recentlySent = [],
	}: TelemetryFixture = {},
) {
	const puts: unknown[] = [];
	let choice = initialChoice;
	await page.route("**/api/settings/telemetry", async (route) => {
		if (route.request().method() === "PUT") {
			const body = route.request().postDataJSON() as { choice?: unknown };
			puts.push(body);
			if (failWrite) {
				await route.fulfill({
					status: 500,
					json: { code: "INTERNAL_SERVER_ERROR", message: "Save failed" },
				});
				return;
			}
			if (body.choice !== "on" && body.choice !== "off") {
				await route.fulfill({
					status: 400,
					json: {
						code: "BAD_REQUEST",
						message: "A usage data choice is required",
					},
				});
				return;
			}
			choice = body.choice;
		}
		await route.fulfill({
			json: {
				choice,
				enabled: choice === "on" && !forcedOff,
				forcedOff,
				recentlySent,
			},
		});
	});
	return puts;
}

async function openHome(
	page: Page,
	state: "prompt" | "hidden" | "reload" = "prompt",
) {
	trackRequests(page);
	const telemetry =
		state === "prompt"
			? null
			: page.waitForResponse(
					(response) =>
						new URL(response.url()).pathname === TELEMETRY_PATH &&
						response.request().method() === "GET",
				);
	if (state === "reload") await page.reload();
	else await page.goto("/new");
	if (telemetry) await (await telemetry).finished();
	await expect(
		page.getByTestId("home").getByTestId("composer-input"),
	).toBeVisible();
	return page.getByTestId("telemetry-consent");
}

test.describe("Usage data consent", () => {
	test("an unset choice offers two equal, unfocused buttons in order", async ({
		page,
	}) => {
		await serveTelemetry(page);
		const consent = await openHome(page);
		await expect(consent.locator("p")).toHaveText(
			"Usage counts are off until you choose. Feature use under a random install id; never a repo or a prompt.",
		);

		const buttons = consent.getByRole("button");
		await expect(buttons).toHaveText(["Share usage counts", "Don't share"]);
		const share = buttons.nth(0);
		const decline = buttons.nth(1);
		const variant = await share.getAttribute("data-variant");
		const size = await share.getAttribute("data-size");
		expect(variant).toMatch(/^(secondary|text|outline|ghost|link)$/);
		expect(size).toMatch(/^(default|xs|sm|lg)$/);
		await expect(decline).toHaveAttribute("data-variant", variant ?? "");
		await expect(decline).toHaveAttribute("data-size", size ?? "");
		await expect(share).not.toBeFocused();
		await expect(decline).not.toBeFocused();
	});

	test("on a phone consent sits below the composer and leaves the input focused", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 375, height: 812 });
		const puts = await serveTelemetry(page);
		const consent = await openHome(page);
		await expect(consent).toBeVisible();
		await settled(page);
		const composer = page.getByTestId("home").getByTestId("thread-composer");
		await expect(composer.getByTestId("composer-input")).toBeFocused();
		const bottom = await composer.evaluate(
			(el) => el.getBoundingClientRect().bottom,
		);
		const top = await consent.evaluate((el) => el.getBoundingClientRect().top);
		expect(top).toBeGreaterThanOrEqual(bottom);
		expect(puts).toEqual([]);
	});

	test("rendering the consent row sends no PUT", async ({ page }) => {
		const puts = await serveTelemetry(page);
		const consent = await openHome(page);
		await expect(consent).toBeVisible();
		await settled(page);
		expect(puts).toEqual([]);
	});

	for (const [label, choice] of [
		["Share usage counts", "on"],
		["Don't share", "off"],
	] as const) {
		test(`${label} saves exactly one ${choice} choice and keeps the row hidden after reload`, async ({
			page,
		}) => {
			const puts = await serveTelemetry(page);
			const consent = await openHome(page);
			const button = consent.getByRole("button", {
				name: label,
				exact: true,
			});
			await expect(button).toBeVisible();
			expect(puts).toEqual([]);
			await button.click();
			await expect(consent).toHaveCount(0);
			await openHome(page, "reload");
			await settled(page);
			await expect(consent).toHaveCount(0);
			expect(puts).toEqual([{ choice }]);
		});
	}

	test("a failed choice shows its error and leaves the row available", async ({
		page,
	}) => {
		const puts = await serveTelemetry(page, { failWrite: true });
		const consent = await openHome(page);
		const share = consent.getByRole("button", {
			name: "Share usage counts",
			exact: true,
		});
		await expect(share).toBeVisible();
		await share.click();
		await expect(
			consent.getByText("Not saved: Save failed", { exact: true }),
		).toBeVisible();
		await expect(share).toBeEnabled();
		expect(puts).toEqual([{ choice: "on" }]);
	});

	test("the row is absent with an on choice, an off choice or an environment lock", async ({
		page,
	}) => {
		const cases: TelemetryFixture[] = [
			{ choice: "on" },
			{ choice: "off" },
			{ choice: null, forcedOff: true },
		];
		const counts: number[] = [];
		for (const fixture of cases) {
			await page.unroute("**/api/settings/telemetry");
			await serveTelemetry(page, fixture);
			const consent = await openHome(page, "hidden");
			await settled(page);
			counts.push(
				await test.step(JSON.stringify(fixture), () => consent.count()),
			);
		}
		expect(counts).toEqual([0, 0, 0]);
	});

	for (const [label, choice, checked] of [
		["Don't share", "off", false],
		["Share usage counts", "on", true],
	] as const) {
		test(`Settings ${label} sends one ${choice} choice and shows the ${checked ? "checked" : "unchecked"} switch`, async ({
			page,
		}) => {
			const puts = await serveTelemetry(page);
			await page.goto("/settings?tab=telemetry");
			const share = page.getByRole("button", {
				name: "Share usage counts",
				exact: true,
			});
			const decline = page.getByRole("button", {
				name: "Don't share",
				exact: true,
			});
			const toggle = page.getByTestId("telemetry-switch");
			await expect(share).toBeVisible();
			await expect(decline).toBeVisible();
			await expect(toggle).toHaveCount(0);
			expect(puts).toEqual([]);
			await page.getByRole("button", { name: label, exact: true }).click();
			await expect(toggle).toBeVisible();
			await expect(toggle).toHaveAttribute("role", "switch");
			await expect(toggle).toHaveAccessibleName("Share usage counts");
			await expect(toggle).toHaveAttribute("aria-checked", String(checked));
			await expect(decline).toHaveCount(0);
			expect(puts).toEqual([{ choice }]);
		});
	}

	test("Settings Usage data shows the disclosure and recently sent payloads", async ({
		page,
	}) => {
		await serveTelemetry(page, {
			choice: "on",
			recentlySent: [
				{ payload: { event: "install_active", distinct_id: "install-1" } },
			],
		});

		await page.goto("/settings?tab=telemetry");
		const checkbox = page.getByRole("switch", {
			name: "Share usage counts",
		});
		await expect(checkbox).toBeVisible({ timeout: 15_000 });
		// The disclosure is folded under the switch (settings.feature); open it.
		await page.getByTestId("telemetry-disclosure").locator("summary").click();
		// Exact, because "what is sent" also appears inside the "Never sent"
		// paragraph and a substring match would resolve to both.
		await expect(page.getByText("What is sent", { exact: true })).toBeVisible();
		await expect(
			page.getByText("The install id", { exact: true }),
		).toBeVisible();
		await expect(
			page.getByText("With every event: the install id"),
		).toBeVisible();
		await expect(page.getByText("Never sent:")).toBeVisible();
		await expect(
			page.getByText("pseudonymous rather than anonymous"),
		).toBeVisible();
		await expect(
			page.getByText("kept for as long as PostHog's plan retains them"),
		).toBeVisible();
		await expect(
			page.getByText("stops collection from that moment"),
		).toBeVisible();
		await expect(checkbox).toBeChecked();

		const recent = page.getByTestId("telemetry-recent");
		await expect(recent.getByRole("heading")).toHaveText("Recently sent1");
		await recent.getByText("install_active", { exact: true }).click();
		await expect(page.getByText('"event": "install_active"')).toBeVisible();
	});
});
