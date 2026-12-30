// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:onboarding

import { expect } from "@playwright/test";
import { test } from "../steps/fixtures";
import { visit } from "../steps/product";

/** The app's first script: a hashed file in a build, the source file from the dev server. */
const ENTRY = /\/(assets\/index-[\w-]+\.js|src\/main\.tsx)$/;

test("a page whose first script cannot load says so, and Reload brings it back with the draft kept", async ({
	page,
}) => {
	// Other specs on this stack share Home's draft: start from none and leave none.
	const dropDraft = () => page.request.delete("/api/drafts/new%3Ahome");
	await dropDraft();
	await visit(page, "/new");
	const box = page.getByTestId("composer-input");
	const saved = page.waitForResponse(
		(r) => r.request().method() === "PUT" && r.url().includes("/api/drafts/"),
	);
	await box.click();
	await page.keyboard.type("Check the pool size");
	await saved;

	const entry = (url: URL) => ENTRY.test(url.pathname);
	await page.route(entry, (route) => route.abort());
	await page.reload();
	const notice = page.getByRole("alert");
	await expect(notice).toContainText("PrismaLens has not loaded");
	await expect(page.locator("[aria-busy=true]")).toHaveCount(0);

	await page.unroute(entry);
	await notice.getByRole("button", { name: "Reload" }).press("Enter");
	await expect(box).toHaveText("Check the pool size", { timeout: 30_000 });
	await expect(page.getByText("PrismaLens has not loaded")).toHaveCount(0);
	await dropDraft();
});
