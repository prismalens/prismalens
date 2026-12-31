// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:onboarding

import { execSync } from "node:child_process";
import { type Browser, expect, type Page } from "@playwright/test";
import { test } from "../steps/fixtures";

/** A device link from the CLI, on the stack this worker runs. */
function cliLink(): string {
	// One command string, as in pair.setup.ts: `pnpm` is a .cmd shim on Windows.
	const out = execSync("pnpm --silent --filter prismalens cli pair", {
		encoding: "utf8",
		windowsHide: true,
		env: {
			...process.env,
			PRISMALENS_HOME: process.env.PRISMALENS_E2E_WORKSPACE_DIR,
		},
	});
	const link = out.match(/https?:\/\/[^\s#]+\/pair#[\w-]+/)?.[0];
	if (!link) throw new Error(`no pairing link in:\n${out}`);
	return link;
}

/** /pair in a context of its own with no cookie: the project's storage state would pair it. */
async function unpaired(
	browser: Browser,
	baseURL: string | undefined,
): Promise<Page> {
	const context = await browser.newContext({
		baseURL,
		storageState: { cookies: [], origins: [] },
	});
	const page = await context.newPage();
	await page.goto("/pair");
	await expect(
		page.getByRole("heading", { name: "Nothing to pair" }),
	).toBeVisible();
	return page;
}

/** A real paste event: a headless browser's own clipboard can't be counted on. */
const paste = (page: Page, text: string) =>
	page.getByLabel("Paste a pairing link").evaluate((el, value) => {
		const clipboardData = new DataTransfer();
		clipboardData.setData("text/plain", value);
		el.dispatchEvent(
			new ClipboardEvent("paste", {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		);
	}, text);

test("a pasted pairing link pairs a device once, and says so the second time", async ({
	browser,
	baseURL,
}) => {
	const link = cliLink();

	const first = await unpaired(browser, baseURL);
	await paste(first, link);
	await expect(first).toHaveURL(/\/new$/);
	await expect(first.getByTestId("home")).toBeVisible();
	await first.context().close();

	const second = await unpaired(browser, baseURL);
	await paste(second, link);
	const used = second.getByRole("heading", {
		name: "This link has been used.",
	});
	const field = second.getByLabel("Paste a pairing link");
	await expect(used).toBeVisible();
	await expect(field).toHaveValue("");
	await expect(second).toHaveURL("/pair");

	// Typed and sent by Enter: the same link goes to the server again.
	await field.fill(link);
	const [again] = await Promise.all([
		second.waitForResponse((r) => r.url().endsWith("/api/pairing/redeem")),
		field.press("Enter"),
	]);
	expect(again.status()).toBe(400);
	await expect(used).toBeVisible();
	await second.context().close();
});
