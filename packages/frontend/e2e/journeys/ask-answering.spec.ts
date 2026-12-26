// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { visit, waitForRun } from "../steps/product";

async function asking(page: Page, text: string): Promise<string> {
	const res = await page.request.post("/api/threads", {
		data: { text, subject: { kind: "none" }, accessLevel: "supervised" },
	});
	expect(res.status(), await res.text()).toBe(200);
	const { investigationId } = (await res.json()) as { investigationId: string };
	return investigationId;
}

const completed = (page: Page, id: string) =>
	waitForRun(page, id, (r) => r.status === "completed", "the turn to finish");

test.describe(() => {
	test.use({ viewport: { width: 1280, height: 800 } });

	test("a click on a waiting row's mark answers it beside the row, and the draft being written stays", async ({
		page,
		unique,
	}) => {
		const id = await asking(
			page,
			`${unique("Mark")} fake-session:ask-long-command`,
		);
		await visit(page, "/new");
		const box = page.locator('.ProseMirror[contenteditable="true"]');
		await expect(box).toBeFocused();
		await page.keyboard.type("A draft I am writing");
		const row = page
			.getByTestId("thread-row-wrap")
			.filter({ has: page.locator(`[data-id="${id}"]`) });

		await row.getByTestId("row-why").click();

		const card = page.getByTestId("row-ask-card");
		await expect(card.getByTestId("row-ask-approve")).toBeVisible();
		await expect(page).toHaveURL(/\/new(?:\?|$)/);
		await expect(box).toHaveText("A draft I am writing");
		// The card drops a press in its first moment, so a click meant for what it covers answers nothing.
		await expect(async () => {
			await card.getByTestId("row-ask-approve").click({ timeout: 1_000 });
			await expect(card).toHaveCount(0, { timeout: 1_000 });
		}).toPass({ timeout: 10_000 });
		await completed(page, id);
		await expect(row.getByTestId("row-asks")).toHaveCount(0);
		await expect(page).toHaveURL(/\/new(?:\?|$)/);
		await expect(box).toHaveText("A draft I am writing");
	});

	test("1 pressed in the empty message box chooses the first answer and sends it", async ({
		page,
		unique,
	}) => {
		const id = await asking(page, `${unique("Choose")} fake-session:elicit`);
		await visit(page, threadPath(id));
		const card = page.getByTestId("ask-dock");
		const first = card.getByTestId("ask-dock-option").first();
		await expect(first).toContainText("Staging");
		await page.locator('.ProseMirror[contenteditable="true"]').click();

		await page.keyboard.press("1");

		await expect(page.getByText("You chose Staging")).toBeVisible();
		await expect(card).toContainText("How far back should I look?");
	});

	test("Escape in the message box folds a waiting ask, keeps the draft, and never stops the turn", async ({
		page,
		unique,
	}) => {
		const id = await asking(
			page,
			`${unique("Escape")} fake-session:ask-long-command`,
		);
		await visit(page, threadPath(id));
		const approve = page.getByTestId("ask-dock-allow");
		await expect(approve).toBeVisible();
		const box = page.locator('.ProseMirror[contenteditable="true"]');
		await box.click();
		await page.keyboard.type("not yet");

		await page.keyboard.press("Escape");
		await expect(page.getByTestId("ask-dock-hidden")).toBeVisible();
		await page.keyboard.press("Escape");

		await expect(box).toHaveText("not yet");
		await expect(page.getByTestId("composer-stop")).toBeVisible();
		await page.getByRole("button", { name: "Show", exact: true }).click();
		await expect(approve).toBeVisible();
	});

	test("Tab from the message box goes to Approve", async ({ page, unique }) => {
		const id = await asking(
			page,
			`${unique("Tab")} fake-session:ask-long-command`,
		);
		await visit(page, threadPath(id));
		const approve = page.getByTestId("ask-dock-allow");
		await expect(approve).toBeVisible();
		await page.locator('.ProseMirror[contenteditable="true"]').click();

		await page.keyboard.press("Tab");

		await expect(approve).toBeFocused();
		await page.keyboard.press("Enter");
		await completed(page, id);
	});
});

for (const viewport of [
	{ width: 390, height: 844 },
	{ width: 195, height: 422 },
])
	test.describe(() => {
		test.use({ viewport });
		test(`a waiting thread ${viewport.width} px wide never scrolls sideways and keeps its title and both answers`, async ({
			page,
			unique,
		}) => {
			const id = await asking(
				page,
				`${unique("Narrow")} fake-session:ask-long-command`,
			);
			await visit(page, threadPath(id));
			const deny = page.getByTestId("ask-dock-deny");
			await expect(deny).toBeVisible();

			const over = await page.evaluate(() => ({
				page: document.documentElement.scrollWidth - window.innerWidth,
				card: [
					...document.querySelectorAll(
						'[data-testid="ask-dock"], [data-testid="ask-dock"] *',
					),
				]
					.filter((e) => {
						const r = e.getBoundingClientRect();
						return r.width > 1 && r.right > window.innerWidth + 1;
					})
					.map((e) => e.outerHTML.slice(0, 80)),
			}));
			expect(over).toEqual({ page: 0, card: [] });
			await expect(page.getByTestId("thread-title")).toBeInViewport();
			for (const button of [page.getByTestId("ask-dock-allow"), deny]) {
				await button.scrollIntoViewIfNeeded();
				await expect(button).toBeInViewport({ ratio: 1 });
			}
			await deny.click();
			await completed(page, id);
		});
	});
