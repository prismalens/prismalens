// Areas (#1419): @area:projects
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";
import { galleryComplete, galleryStill, motionDone } from "../steps/gallery";

const SIZES = [
	[1280, 900],
	[390, 844],
] as const;
const dark = (page: Page, baseURL?: string) =>
	page.context().addCookies([
		{
			name: "prismalens-theme",
			value: "dark",
			url: `${new URL(baseURL ?? "").origin}/`,
		},
	]);

const SHOT = process.env.SHOT ?? "after";

test("WEBSHOT script rows", async ({ page, baseURL }) => {
	test.skip(SHOT === "before", "the gallery state is the change itself");
	test.setTimeout(240_000);
	await dark(page, baseURL);
	for (const [width, height] of SIZES) {
		await page.setViewportSize({ width, height });
		await page.goto("/_design");
		await galleryComplete(page);
		await galleryStill(page);
		const box = page
			.locator(
				'[data-kit-state="project-scripts"], [data-gallery-state="project-scripts"]',
			)
			.first();
		await box.scrollIntoViewIfNeeded();
		await motionDone(page);
		await page.waitForTimeout(1_500);
		await box.screenshot({
			path: `design-shots/scripts-rows-${width}-dark.png`,
		});
	}
});

test("WEBSHOT scripts page", async ({ page, baseURL }) => {
	test.setTimeout(240_000);
	await dark(page, baseURL);
	const at = join(mkdtempSync(join(tmpdir(), "work-")), "storefront");
	mkdirSync(at);
	const git = (...a: string[]) =>
		execFileSync(
			"git",
			["-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...a],
			{ cwd: at },
		);
	git("init", "-q", "-b", "main");
	writeFileSync(join(at, "README.md"), "x");
	git("add", "-A");
	git("commit", "-qm", "first");
	await page.goto("/settings?tab=projects&add=1");
	const d = page.getByTestId("add-project-dialog");
	await d.getByTestId("add-project-source").fill(at);
	await expect(d.getByTestId("add-project-submit")).toBeEnabled({
		timeout: 15_000,
	});
	await d.getByTestId("add-project-submit").click();
	await expect(page.getByTestId("project-page")).toBeVisible({
		timeout: 20_000,
	});
	if (SHOT === "after") {
		for (const [width, height] of SIZES) {
			await page.setViewportSize({ width, height });
			await page.reload();
			await page.getByTestId("project-add-script").click();
			await page.getByTestId("script-name").fill("Dev server");
			await page.getByTestId("script-command").fill("pnpm dev");
			await page.getByLabel("When a worktree is made").check();
			await expect(page.getByText("Connecting")).toHaveCount(0);
			await motionDone(page);
			await page.screenshot({
				path: `design-shots/scripts-dialog-after-${width}-dark.png`,
			});
		}
		await page.reload();
		await page.getByTestId("project-add-script").click();
		await page.getByTestId("script-name").fill("Dev server");
		await page.getByTestId("script-command").fill("pnpm dev");
		await page.getByLabel("When a worktree is made").check();
		await page.getByTestId("script-save").click();
		await expect(page.getByTestId("project-script")).toHaveCount(1);
	}
	for (const [width, height] of SIZES) {
		await page.setViewportSize({ width, height });
		await page.reload();
		if (SHOT === "after")
			await expect(page.getByTestId("project-script")).toHaveCount(1);
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		await expect(page.getByText("Connecting")).toHaveCount(0);
		await page.waitForTimeout(1_000);
		await page.screenshot({
			path: `design-shots/scripts-page-${SHOT}-${width}-dark.png`,
		});
	}
});
