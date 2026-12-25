// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel
// Areas (#1419): @area:thread/composer

import { expect, type Locator, type Page } from "@playwright/test";
import { threadPath } from "@prismalens/contracts/thread-paths";
import { test } from "../steps/fixtures";
import { visit, waitForRun } from "../steps/product";

/** Both buttons whole on screen, with nothing over them. */
async function inReach(...buttons: Locator[]) {
	for (const b of buttons) {
		await expect(b).toBeInViewport({ ratio: 1 });
		await b.click({ trial: true });
		await expect(b).toBeInViewport({ ratio: 1 });
	}
}

const WIDE = { viewport: { width: 1280, height: 800 } };
// Under a finger a row shows no pin over the mark that opens its card.
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true };

test.describe(() => {
	test.use(PHONE);
	test("on a phone, a long command and a long title leave Approve and Decline on screen, folded and open, in the thread and in the row's sheet", async ({
		page,
		unique,
	}) => {
		const title = unique("Migrate");
		const res = await page.request.post("/api/threads", {
			data: {
				text: `${title} fake-session:ask-long-command`,
				subject: { kind: "none" },
				accessLevel: "supervised",
			},
		});
		expect(res.status(), await res.text()).toBe(200);
		const { investigationId: id } = (await res.json()) as {
			investigationId: string;
		};
		await visit(page, threadPath(id));

		const check = async (card: Locator, approve: string, decline: string) => {
			const buttons = [card.getByTestId(approve), card.getByTestId(decline)];
			const folds = card.getByTestId("ask-fold");
			await expect(folds).toHaveCount(2);
			await inReach(...buttons);
			await folds.nth(0).getByRole("button", { name: "Show all" }).tap();
			await folds.nth(1).getByRole("button", { name: "Show all" }).tap();
			await inReach(...buttons);
			// Open, the last line of the command can be read.
			const last = folds.nth(1).getByText("--step 20", { exact: false });
			await last.evaluate((el) => el.scrollIntoView({ block: "end" }));
			await inReach(...buttons);
		};
		const dock = page.getByTestId("ask-dock");
		await expect(dock).toContainText("--step 20");
		await check(dock, "ask-dock-allow", "ask-dock-deny");

		await visit(page, "/new");
		const row = page
			.getByTestId("phone-menu")
			.getByTestId("thread-row-wrap")
			.filter({ has: page.locator(`[data-id="${id}"]`) });
		if (!(await row.isVisible())) await page.getByTestId("strip-menu").tap();
		await row.getByTestId("row-why").tap();
		const sheet = page.getByTestId("row-ask-card");
		await expect(sheet).toContainText("--step 20");
		await check(sheet, "row-ask-approve", "row-ask-decline");

		await sheet.getByTestId("row-ask-approve").tap();
		await waitForRun(
			page,
			id,
			(r) => r.status === "completed",
			"the turn to finish",
		);
	});
});

/** Turns the wheel over an opened text until its end, then reads the line on screen there. */
async function lastLine(page: Page, fold: Locator) {
	const code = fold.locator("code");
	await code.hover({ position: { x: 40, y: 20 } });
	await expect(async () => {
		await page.mouse.wheel(0, 100_000);
		const line = await code.evaluate((el) => {
			const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			let last: Node = el;
			while (text.nextNode()) last = text.currentNode;
			const range = document.createRange();
			range.selectNodeContents(last);
			const box = Array.from(range.getClientRects()).at(-1) as DOMRect;
			const at = document.elementFromPoint(
				box.x + box.width / 2,
				box.y + box.height / 2,
			);
			return el.contains(at) ? (el.textContent ?? "").split("\n").at(-1) : null;
		});
		expect(line).toBe(
			"pnpm --filter checkout-api run migrate:step --env staging --step 1090",
		);
	}).toPass({ timeout: 10_000 });
}

for (const [where, use] of [
	["a wide screen", WIDE],
	["a phone", PHONE],
] as const)
	test.describe(() => {
		test.use(use);
		test(`a command of 75,000 characters is read to its last line on ${where}, in the thread and beside its row, with Approve and Decline in view`, async ({
			page,
			unique,
		}) => {
			const res = await page.request.post("/api/threads", {
				data: {
					text: `${unique("Migrate all")} fake-session:ask-huge-command`,
					subject: { kind: "none" },
					accessLevel: "supervised",
				},
			});
			expect(res.status(), await res.text()).toBe(200);
			const { investigationId: id } = (await res.json()) as {
				investigationId: string;
			};
			const read = async (card: Locator, approve: string, decline: string) => {
				const buttons = [card.getByTestId(approve), card.getByTestId(decline)];
				const fold = card.getByTestId("ask-fold");
				await expect(fold).toHaveCount(1);
				await inReach(...buttons);
				await fold.getByRole("button", { name: "Show all" }).click();
				await inReach(...buttons);
				await lastLine(page, fold);
				await inReach(...buttons);
				await expect(card).not.toContainText("characters");
				await fold.getByRole("button", { name: "Hide" }).click();
				await expect(
					fold.getByRole("button", { name: "Show all" }),
				).toBeVisible();
			};
			const dock = page.getByTestId("ask-dock");
			const row = page
				.getByTestId("thread-row-wrap")
				.filter({ has: page.locator(`[data-id="${id}"]`) });
			const beside = page.getByTestId("row-ask-card");

			await visit(page, threadPath(id));
			await read(dock, "ask-dock-allow", "ask-dock-deny");
			await visit(page, "/new");
			if (use === PHONE) {
				const listed = page.getByTestId("phone-menu").locator(row);
				if (!(await listed.isVisible()))
					await page.getByTestId("strip-menu").tap();
				await listed.getByTestId("row-why").tap();
			} else {
				// The editor takes the focus as it loads, which closes an open card.
				await expect(
					page.locator('.ProseMirror[contenteditable="true"]'),
				).toBeFocused();
				await row.hover();
			}
			await read(beside, "row-ask-approve", "row-ask-decline");
			await beside.getByTestId("row-ask-approve").click();
			await waitForRun(
				page,
				id,
				(r) => r.status === "completed",
				"the turn to finish",
			);
		});
	});
