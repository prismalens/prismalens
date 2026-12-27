import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
// Areas (#1419): @area:onboarding
for (const width of [1280, 390])
	test(`WEBSHOT pair ${width}`, async ({ browser, baseURL }) => {
		const context = await browser.newContext({
			baseURL,
			colorScheme: "dark",
			storageState: { cookies: [], origins: [] },
			viewport: { width, height: 844 },
		});
		await context.addCookies([
			{ name: "prismalens-theme", value: "dark", url: `${new URL(baseURL ?? "").origin}/` },
		]);
		const page = await context.newPage();
		await page.goto("/pair");
		const field = page.getByLabel("Paste a pairing link");
		await expect(field).toBeVisible();
		await page.evaluate(() => document.fonts.ready);
		await page.waitForTimeout(600);
		await page.screenshot({ path: `design-shots/pair-paste-${width}-dark.png` });
		await field.fill("hello");
		await field.press("Enter");
		await expect(page.getByText("That isn't a pairing link.")).toBeVisible();
		await page.screenshot({ path: `design-shots/pair-paste-wrong-${width}-dark.png` });
		await context.close();
	});
