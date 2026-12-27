
for (const size of [
	{ width: 1280, height: 900 },
	{ width: 390, height: 844 },
]) {
	const dir = process.env.WEBSHOT_DIR ?? "design-shots";
	const start = async (page: Page, height = size.height) => {
		const url = test.info().project.use.baseURL ?? "http://localhost";
		await page.context().addCookies([
			{ name: "prismalens-theme", value: "dark", url: `${new URL(url).origin}/` },
		]);
		await page.setViewportSize({ width: size.width, height });
	};
	test(`WEBSHOT text permissions ${size.width}`, async ({ page }) => {
		await start(page, size.width === 390 ? 1700 : 1300);
		await serveHarnesses(
			page,
			[OPENCODE_INSTALLED, ...RUNNABLE.filter((h) => h.id !== "opencode"), { ...GROK_MISSING, installed: true }],
			{ runnable: true, harness: "claude-code", pinned: false, pinnedBy: null, blockedReason: null },
		);
		await serveHarnessSettings(page, { harness: "claude-code" });
		await openPermissions(page);
		await page.waitForTimeout(600);
		await page.screenshot({ path: `${dir}/text-permissions-${size.width}.png` });
	});
	test(`WEBSHOT text runs ${size.width}`, async ({ page }) => {
		await start(page, size.width === 390 ? 2600 : 1900);
		await page.goto("/settings?tab=runs");
		await expect(page.getByTestId("run-workspace-settings")).toBeVisible({ timeout: 20_000 });
		await page.waitForTimeout(600);
		await page.screenshot({ path: `${dir}/text-runs-${size.width}.png` });
	});
	for (const tab of ["devices", "about", "previews", "triggers"])
		test(`WEBSHOT text ${tab} ${size.width}`, async ({ page }) => {
			await start(page, size.width === 390 ? 1700 : 1300);
			await page.goto(`/settings?tab=${tab}`);
			await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 20_000 });
			await page.evaluate(() => document.fonts.ready);
			await page.waitForTimeout(1500);
			await page.screenshot({ path: `${dir}/text-${tab}-${size.width}.png` });
		});
	test(`WEBSHOT text gallery ${size.width}`, async ({ page }) => {
		test.setTimeout(200_000);
		await start(page);
		await page.goto("/_design");
		await expect(page.locator('[data-testid="design-gallery"][data-complete="true"]')).toBeVisible({ timeout: 120_000 });
		for (const id of ["app-faults", "git-state-strip"]) {
			const box = page.locator(`[data-kit-state="${id}"], [data-gallery-state="${id}"]`).first();
			await box.scrollIntoViewIfNeeded();
			await page.evaluate(() => document.fonts.ready);
			await page.waitForTimeout(4000);
			await box.scrollIntoViewIfNeeded();
			await box.screenshot({ path: `${dir}/text-${id}-${size.width}.png` });
		}
	});
}
